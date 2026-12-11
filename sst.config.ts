/// <reference path="./.sst/platform/config.d.ts" />

export default $config({
  app(input) {
    return {
      name: "ku-swt",
      removal: input?.stage === "production" ? "retain" : "remove",
      home: "aws",
      providers: {
        aws: {
          region: "ap-northeast-2",
        },
      },
    };
  },
  async run() {
    const stage = $app.stage;
    const isProd = stage === "production";
    const accountId = process.env.AWS_ACCOUNT_ID;

    // ==========================================================================
    // DynamoDB Tables (운영은 Terraform 관리, 나머지는 stage별 생성)
    // ==========================================================================
    const productionTable = (name: string) => ({
      name,
      arn: `arn:aws:dynamodb:ap-northeast-2:*:table/${name}`,
    });

    const tables = isProd
      ? {
          user: productionTable("USER_TABLE"),
          authData: productionTable("AUTH_DATA_TABLE"),
          courseData: productionTable("COURSE_DATA_TABLE"),
          userCourse: productionTable("USER_COURSE_TABLE"),
        }
      : {
          user: new sst.aws.Dynamo("UserTable", {
            fields: { user_id: "string", sort_key: "string", email: "string" },
            primaryIndex: { hashKey: "user_id", rangeKey: "sort_key" },
            globalIndexes: {
              EmailIndex: { hashKey: "email", projection: "all" },
            },
            transform: { table: { name: `ku-swt-${stage}-USER_TABLE` } },
          }),
          authData: new sst.aws.Dynamo("AuthDataTable", {
            fields: {
              user_id: "string",
              sort_key: "string",
              email: "string",
              token_hash: "string",
            },
            primaryIndex: { hashKey: "user_id", rangeKey: "sort_key" },
            globalIndexes: {
              TokenHashIndex: { hashKey: "token_hash", projection: "all" },
              auth_email_index: { hashKey: "email", projection: "all" },
            },
            transform: { table: { name: `ku-swt-${stage}-AUTH_DATA_TABLE` } },
          }),
          courseData: new sst.aws.Dynamo("CourseDataTable", {
            fields: { course_id: "string" },
            primaryIndex: { hashKey: "course_id" },
            transform: { table: { name: `ku-swt-${stage}-COURSE_DATA_TABLE` } },
          }),
          userCourse: new sst.aws.Dynamo("UserCourseTable", {
            fields: {
              user_id: "string",
              sort_key: "string",
              saved_at: "string",
              updated_at: "string",
            },
            primaryIndex: { hashKey: "user_id", rangeKey: "sort_key" },
            globalIndexes: {
              usercourse_saved_at_index: {
                hashKey: "user_id",
                rangeKey: "saved_at",
                projection: "all",
              },
              usercourse_updated_at_index: {
                hashKey: "user_id",
                rangeKey: "updated_at",
                projection: "all",
              },
            },
            transform: { table: { name: `ku-swt-${stage}-USER_COURSE_TABLE` } },
          }),
        };

    const tableNames = {
      user: tables.user.name,
      authData: tables.authData.name,
      courseData: tables.courseData.name,
      userCourse: tables.userCourse.name,
    };
    const dynamoDbArns = {
      userTable: tables.user.arn,
      authDataTable: tables.authData.arn,
      courseDataTable: tables.courseData.arn,
      userCourseTable: tables.userCourse.arn,
    };

    // 외부 정보 캐시 (#63, D15). 운영 테이블은 Terraform 관리 대상이라 아직 없다.
    // production에서는 테이블·환경 변수·권한을 두지 않아 캐시 없이 기한·재시도·차단만 동작한다.
    const safetyCacheTable = isProd
      ? null
      : new sst.aws.Dynamo("SafetyCacheTable", {
          fields: { cache_key: "string" },
          primaryIndex: { hashKey: "cache_key" },
          ttl: "ttl",
          transform: { table: { name: `ku-swt-${stage}-SAFETY_CACHE` } },
        });
    const safetyCacheEnv = safetyCacheTable
      ? { SAFETY_CACHE_TABLE_NAME: safetyCacheTable.name }
      : {};
    // Weather, Medical만 SAFETY_CACHE를 읽고 쓴다. 다른 함수에는 주지 않는다(SR2).
    const safetyCachePermissions = safetyCacheTable
      ? [
          {
            actions: ["dynamodb:GetItem", "dynamodb:PutItem"],
            resources: [safetyCacheTable.arn],
          },
        ]
      : [];

    const productionGpxBucketName = process.env.GPX_BUCKET_NAME ||
      (accountId
        ? `ku-swt-production-gpx-${accountId}-ap-northeast-2-an`
        : "ku-swt-production-gpx");
    const gpxBucket = isProd
      ? { name: productionGpxBucketName, arn: `arn:aws:s3:::${productionGpxBucketName}` }
      : new sst.aws.Bucket("GpxBucket");
    const { name: gpxBucketName, arn: gpxBucketArn } = gpxBucket;

    // ==========================================================================
    // Cognito User Pool
    // ==========================================================================
    const userPool = new sst.aws.CognitoUserPool("UserPool", {
      usernames: ["email"],
      transform: {
        userPool: {
          autoVerifiedAttributes: [],
          // SES 이용하여 이메일 보내기 
          // https://www.pulumi.com/registry/packages/aws/api-docs/cognito/userpool/#userpoolemailconfiguration
          emailConfiguration: {
            emailSendingAccount: "DEVELOPER",
            fromEmailAddress: "KU 둘레길 <no-reply@ku-smartwalkingtour.site>",
            sourceArn: `arn:aws:ses:ap-northeast-2:${accountId}:identity/ku-smartwalkingtour.site`
          },
        },
      },
    });

    const userPoolClient = userPool.addClient("UserPoolClient", {
      transform: {
        client: {
          explicitAuthFlows: [
            "ALLOW_USER_PASSWORD_AUTH",
            "ALLOW_REFRESH_TOKEN_AUTH",
          ],
        },
      },
    });

    // ==========================================================================
    // Environment Variables
    // ==========================================================================
    const commonEnv = {
      USER_TABLE_NAME: tableNames.user,
      AUTH_DATA_TABLE_NAME: tableNames.authData,
      COURSE_DATA_TABLE_NAME: tableNames.courseData,
      USER_COURSE_TABLE_NAME: tableNames.userCourse,
    };

    const authEnv = {
      ...commonEnv,
      COGNITO_USER_POOL_ID: userPool.id,
      COGNITO_CLIENT_ID: userPoolClient.id,
    };

    const weatherEnv = {
      ...commonEnv,
      KMA_API_KEY: process.env.KMA_API_KEY!,
      AIRKOREA_API_KEY: process.env.AIRKOREA_API_KEY!,
      ...safetyCacheEnv,
    };

    const coursesEnv = {
      ...commonEnv,
      GPX_BUCKET_NAME: gpxBucketName,
      DURUNUBI_SERVICE_KEY: process.env.DURUNUBI_SERVICE_KEY!,
      SEOUL_TRAIL_API_KEY: process.env.SEOUL_TRAIL_API_KEY!,
    };

    const medicalEnv = {
      ...commonEnv,
      NMC_HOSPITAL_ENDPOINT:
        process.env.NMC_HOSPITAL_ENDPOINT ||
        "http://apis.data.go.kr/B551182/hospInfoServicev2",
      NMC_HOSPITAL_KEY: process.env.NMC_HOSPITAL_KEY!,
      ...safetyCacheEnv,
    };

    // ==========================================================================
    // Lambda Function Common Settings
    // ==========================================================================
    const nodejsConfig = {
      format: "cjs" as const,
    };

    // ==========================================================================
    // DynamoDB Access Permission
    // ==========================================================================
    const dynamoDbPermissions = {
      actions: [
        "dynamodb:GetItem",
        "dynamodb:PutItem",
        "dynamodb:UpdateItem",
        "dynamodb:DeleteItem",
        "dynamodb:Query",
        "dynamodb:Scan",
        "dynamodb:BatchGetItem",
        "dynamodb:BatchWriteItem",
      ],
      resources: [
        dynamoDbArns.userTable,
        dynamoDbArns.authDataTable,
        dynamoDbArns.courseDataTable,
        dynamoDbArns.userCourseTable,
        $interpolate`${dynamoDbArns.userTable}/index/*`,
        $interpolate`${dynamoDbArns.authDataTable}/index/*`,
        $interpolate`${dynamoDbArns.courseDataTable}/index/*`,
        $interpolate`${dynamoDbArns.userCourseTable}/index/*`,
      ],
    };

    // Courses Function 전용 (#38, F3): COURSE_DATA는 읽기만 허용한다.
    // 다른 테이블 권한은 dynamoDbPermissions와 같다. 함수별 최소 권한 전체 적용은 #53(D3)에서 한다.
    const coursesDynamoDbPermissions = [
      {
        actions: dynamoDbPermissions.actions,
        resources: [
          dynamoDbArns.userTable,
          dynamoDbArns.authDataTable,
          dynamoDbArns.userCourseTable,
          $interpolate`${dynamoDbArns.userTable}/index/*`,
          $interpolate`${dynamoDbArns.authDataTable}/index/*`,
          $interpolate`${dynamoDbArns.userCourseTable}/index/*`,
        ],
      },
      {
        actions: [
          "dynamodb:GetItem",
          "dynamodb:Query",
          "dynamodb:Scan",
          "dynamodb:BatchGetItem",
        ],
        resources: [
          dynamoDbArns.courseDataTable,
          $interpolate`${dynamoDbArns.courseDataTable}/index/*`,
        ],
      },
    ];

    // ==========================================================================
    // Cognito Permission
    // ==========================================================================
    const cognitoPermissions = {
      actions: ["cognito-idp:*"],
      resources: ["*"],
    };

    // ==========================================================================
    // SES Permission (Email)
    // ==========================================================================
    const sesPermissions = {
      actions: ["ses:SendEmail", "ses:SendRawEmail"],
      resources: ["*"],
    };

    // ==========================================================================
    // API Gateway
    // ==========================================================================
    const api = new sst.aws.ApiGatewayV2("Api", {
      cors: {
        allowOrigins: ["*"],
        allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        allowHeaders: ["Content-Type", "Authorization", "X-Amz-Date", "X-Api-Key"],
      },
    });

    // ==========================================================================
    // S3 Permission (GPX Storage)
    // ==========================================================================
    const s3Permissions = {
      actions: ["s3:GetObject"],
      resources: [gpxBucketArn, $interpolate`${gpxBucketArn}/*`],
    };

    // Cognito Authorizer 설정
    const jwtAuth = api.addAuthorizer({
      name: "user-pool-authorizer",
      jwt: {
        audiences: [userPoolClient.id],
        issuer: $interpolate`https://cognito-idp.ap-northeast-2.amazonaws.com/${userPool.id}`,
      },
    });

    // ==========================================================================
    // Domain Functions
    // ==========================================================================
    
    // Auth Function
    const authFunction = new sst.aws.Function("AuthFunction", {
      handler: "src/functions/auth/index.handler",
      memory: "256 MB" as const,
      timeout: "10 seconds" as const,
      permissions: [dynamoDbPermissions, sesPermissions, cognitoPermissions],
      environment: authEnv,
      nodejs: nodejsConfig,
    });

    // Weather Function
    const weatherFunction = new sst.aws.Function("WeatherFunction", {
      handler: "src/functions/weather/index.handler",
      memory: "256 MB" as const,
      timeout: "15 seconds" as const,
      permissions: [dynamoDbPermissions, ...safetyCachePermissions],
      environment: weatherEnv,
      nodejs: nodejsConfig,
    });

    // Courses Function
    const coursesFunction = new sst.aws.Function("CoursesFunction", {
      handler: "src/functions/courses/index.handler",
      memory: "256 MB" as const,
      timeout: "10 seconds" as const,
      permissions: [...coursesDynamoDbPermissions, s3Permissions],
      environment: coursesEnv,
      nodejs: nodejsConfig,
    });

    // User Function
    const userFunction = new sst.aws.Function("UserFunction", {
      handler: "src/functions/user/index.handler",
      memory: "256 MB" as const,
      timeout: "10 seconds" as const,
      permissions: [dynamoDbPermissions],
      environment: authEnv,
      nodejs: nodejsConfig,
    });

    // Medical Function
    const medicalFunction = new sst.aws.Function("MedicalFunction", {
      handler: "src/functions/medical/index.handler",
      memory: "256 MB" as const,
      timeout: "15 seconds" as const,
      permissions: [dynamoDbPermissions, ...safetyCachePermissions],
      environment: medicalEnv,
      nodejs: nodejsConfig,
    });

    // ==========================================================================
    // Auth Routes
    // ==========================================================================
    api.route("POST /auth/register", authFunction.arn);
    api.route("POST /auth/login", authFunction.arn);
    api.route("POST /auth/refresh-token", authFunction.arn);
    api.route("POST /auth/forgot-password/send", authFunction.arn);
    api.route("POST /auth/forgot-password/verify", authFunction.arn);

    api.route(
      "POST /auth/logout",
      authFunction.arn,
      {
        auth: {
          jwt: {
            authorizer: jwtAuth.id,
          },
        },
      }
    );

    // ==========================================================================
    // Weather Routes
    // ==========================================================================
    api.route(
      "GET /weather",
      weatherFunction.arn,
      {
        auth: {
          jwt: {
            authorizer: jwtAuth.id,
          },
        },
      }
    );

    api.route(
      "GET /weather/summary",
      weatherFunction.arn,
      {
        auth: {
          jwt: {
            authorizer: jwtAuth.id,
          },
        },
      }
    );

    api.route(
      "GET /weather/airquality",
      weatherFunction.arn,
      {
        auth: {
          jwt: {
            authorizer: jwtAuth.id,
          },
        },
      }
    );

    // ==========================================================================
    // Courses Routes
    // ==========================================================================
    api.route(
      "GET /courses/home",
      coursesFunction.arn,
      {
        auth: {
          jwt: {
            authorizer: jwtAuth.id,
          },
        },
      }
    );

    api.route(
      "GET /courses/course",
      coursesFunction.arn,
      {
        auth: {
          jwt: {
            authorizer: jwtAuth.id,
          },
        },
      }
    );

    api.route(
      "GET /courses/{courseId}",
      coursesFunction.arn,
      {
        auth: {
          jwt: {
            authorizer: jwtAuth.id,
          },
        },
      }
    );

    api.route(
      "GET /courses/{courseId}/coordinates",
      coursesFunction.arn,
      {
        auth: {
          jwt: {
            authorizer: jwtAuth.id,
          },
        },
      }
    );

    // ==========================================================================
    // User Routes
    // ==========================================================================
    api.route(
      "GET /user/profile",
      userFunction.arn,
      {
        auth: {
          jwt: {
            authorizer: jwtAuth.id,
          },
        },
      }
    );

    api.route(
      "PATCH /user/settings",
      userFunction.arn,
      {
        auth: {
          jwt: {
            authorizer: jwtAuth.id,
          },
        },
      }
    );

    api.route(
      "PATCH /user/password",
      userFunction.arn,
      {
        auth: {
          jwt: {
            authorizer: jwtAuth.id,
          },
        },
      }
    );

    api.route(
      "DELETE /user/withdraw",
      userFunction.arn,
      {
        auth: {
          jwt: {
            authorizer: jwtAuth.id,
          },
        },
      }
    );

    // ==========================================================================
    // User Coordinates & Stats Routes
    // ==========================================================================
    api.route(
      "PUT /user/coordinates",
      userFunction.arn,
      {
        auth: {
          jwt: {
            authorizer: jwtAuth.id,
          },
        },
      }
    );

    api.route(
      "GET /user/stats",
      userFunction.arn,
      {
        auth: {
          jwt: {
            authorizer: jwtAuth.id,
          },
        },
      }
    );

    api.route(
      "POST /user/stats/walk",
      userFunction.arn,
      {
        auth: {
          jwt: {
            authorizer: jwtAuth.id,
          },
        },
      }
    );

    // ==========================================================================
    // User Saved Courses Routes
    // ==========================================================================
    api.route(
      "GET /user/courses/saved-courses",
      userFunction.arn,
      {
        auth: {
          jwt: {
            authorizer: jwtAuth.id,
          },
        },
      }
    );

    api.route(
      "PUT /user/courses/saved-courses/{courseId}",
      userFunction.arn,
      {
        auth: {
          jwt: {
            authorizer: jwtAuth.id,
          },
        },
      }
    );

    api.route(
      "DELETE /user/courses/saved-courses/{courseId}",
      userFunction.arn,
      {
        auth: {
          jwt: {
            authorizer: jwtAuth.id,
          },
        },
      }
    );

    // ==========================================================================
    // User Recent Courses Routes
    // ==========================================================================
    api.route(
      "GET /user/courses/recent-courses",
      userFunction.arn,
      {
        auth: {
          jwt: {
            authorizer: jwtAuth.id,
          },
        },
      }
    );

    api.route(
      "PUT /user/courses/recent-courses/{courseId}",
      userFunction.arn,
      {
        auth: {
          jwt: {
            authorizer: jwtAuth.id,
          },
        },
      }
    );

    api.route(
      "DELETE /user/courses/recent-courses/{courseId}",
      userFunction.arn,
      {
        auth: {
          jwt: {
            authorizer: jwtAuth.id,
          },
        },
      }
    );

    // ==========================================================================
    // Medical Routes
    // ==========================================================================
    api.route(
      "GET /medical/search",
      medicalFunction.arn,
      {
        auth: {
          jwt: {
            authorizer: jwtAuth.id,
          },
        },
      }
    );

    // ==========================================================================
    // Health Check (No Auth Required)
    // ==========================================================================
    api.route("GET /health", {
      handler: "src/functions/health/index.handler",
      memory: "128 MB",
      timeout: "5 seconds",
      nodejs: nodejsConfig,
    });

    // ==========================================================================
    // API Documentation (No Auth Required)
    // ==========================================================================
    api.route("GET /api-docs", {
      handler: "src/functions/docs/index.handler",
      memory: "128 MB",
      timeout: "5 seconds",
      nodejs: nodejsConfig,
    });

    api.route("GET /api-docs/json", {
      handler: "src/functions/docs/json.handler",
      memory: "128 MB",
      timeout: "5 seconds",
      nodejs: nodejsConfig,
    });

    // ==========================================================================
    // CloudWatch Alarms (Production Only)
    // ==========================================================================
    if (isProd) {
      // SNS Topic for alarm notifications
      const alarmTopic = new sst.aws.SnsTopic("AlarmTopic");

      // API Gateway 5xx Error Alarm
      new aws.cloudwatch.MetricAlarm("Api5xxAlarm", {
        name: "ku-swt-api-5xx-errors",
        comparisonOperator: "GreaterThanThreshold",
        evaluationPeriods: 1,
        metricName: "5XXError",
        namespace: "AWS/ApiGateway",
        period: 300,
        statistic: "Sum",
        threshold: 10,
        alarmDescription: "API Gateway 5xx errors exceeded threshold",
        dimensions: {
          ApiId: api.nodes.api.id,
        },
        alarmActions: [alarmTopic.arn],
      });

      // API Gateway 4xx Error Alarm
      new aws.cloudwatch.MetricAlarm("Api4xxAlarm", {
        name: "ku-swt-api-4xx-errors",
        comparisonOperator: "GreaterThanThreshold",
        evaluationPeriods: 1,
        metricName: "4XXError",
        namespace: "AWS/ApiGateway",
        period: 300,
        statistic: "Sum",
        threshold: 100,
        alarmDescription: "API Gateway 4xx errors exceeded threshold",
        dimensions: {
          ApiId: api.nodes.api.id,
        },
        alarmActions: [alarmTopic.arn],
      });

      // API Gateway Latency Alarm
      new aws.cloudwatch.MetricAlarm("ApiLatencyAlarm", {
        name: "ku-swt-api-high-latency",
        comparisonOperator: "GreaterThanThreshold",
        evaluationPeriods: 2,
        metricName: "Latency",
        namespace: "AWS/ApiGateway",
        period: 300,
        statistic: "Average",
        threshold: 3000,
        alarmDescription: "API Gateway average latency exceeded 3 seconds",
        dimensions: {
          ApiId: api.nodes.api.id,
        },
        alarmActions: [alarmTopic.arn],
      });
    }

    // ==========================================================================
    // Outputs
    // ==========================================================================
    return {
      api: api.url,
      gpxBucket: gpxBucketName,
      tables: tableNames,
    };
  },
});
