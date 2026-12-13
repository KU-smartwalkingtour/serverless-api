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

    // 외부 정보 캐시 (#63, #107, D15). 지워져도 다시 채워지는 데이터라서
    // 운영 원본 테이블과 달리 production에서도 SST가 stage별로 만든다.
    // production은 removal: "retain"이라 스택을 지워도 테이블은 남는다.
    const safetyCacheTable = new sst.aws.Dynamo("SafetyCacheTable", {
      fields: { cache_key: "string" },
      primaryIndex: { hashKey: "cache_key" },
      ttl: "ttl",
      transform: { table: { name: `ku-swt-${stage}-SAFETY_CACHE` } },
    });
    const safetyCacheEnv = { SAFETY_CACHE_TABLE_NAME: safetyCacheTable.name };
    // Weather, Medical, SafetyInfo만 SAFETY_CACHE를 읽고 쓴다. 다른 함수에는 주지 않는다(SR2).
    const safetyCachePermissions = [
      {
        actions: ["dynamodb:GetItem", "dynamodb:PutItem"],
        resources: [safetyCacheTable.arn],
      },
    ];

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
    // 아키텍처 베이스라인 (#116, P1 2절): Node.js가 /opt에서 찾는 패키지 경로로 배치한다.
    // ==========================================================================
    const dataAccessLayer = new aws.lambda.LayerVersion("DataAccessLayer", {
      layerName: `ku-swt-${stage}-data-access`,
      compatibleRuntimes: ["nodejs20.x"],
      code: new $util.asset.AssetArchive({
        // Pulumi 엔진은 상대 경로를 .sst/platform 기준으로 해석하므로 프로젝트 루트의 절대 경로를 쓴다.
        "nodejs/node_modules/data-access": new $util.asset.FileArchive(`${$cli.paths.root}/layers/data-access/nodejs`),
      }),
    }, {
      // #43(D9): 새 버전을 발행해도 이전 버전을 지우지 않는다. keep·고정 함수가 계속 쓰고, 복귀할 수 있어야 한다.
      // provider 속성 skipDestroy 대신 Pulumi 리소스 옵션을 쓴다. 옵션 추가만으로는 Layer를 교체(재발행)하지 않는다.
      retainOnDelete: true,
    });

    // #43(D9): 함수별 Layer 버전 고정. 고정표는 layers/data-access/pins.json이다(Layer 아카이브 밖이라 고정만 바꿔도 새 버전을 발행하지 않는다).
    // - 값이 없거나 "keep"(기본값): 함수를 처음 만들 때만 이번 배포의 발행본을 연결하고, 이미 있는 함수는
    //   배포된 Layer 참조를 그대로 둔다(ignoreChanges). 모든 함수가 최신 발행본을 자동으로 따라가지 않는다.
    // - "published": 이번 배포가 발행한 버전으로 올린다. 기존 함수의 첫 Layer 연결과 새 메서드 승격에 쓴다.
    // - 양의 정수: 그 번호의 버전에 고정한다(승격·복귀). 번호는 추측하지 않고 실제 발행된 번호만 적는다.
    // 한 함수의 값만 바꾸면 나머지 함수의 Layer 참조는 그대로다.
    const dataAccessConsumers = [
      "AuthFunction",
      "CoursesFunction",
      "UserFunction",
      "WeatherFunction",
      "MedicalFunction",
      "CourseCatalogFunction",
      "UserActivityFunction",
      "IdentityFunction",
      "SafetyInfoFunction",
    ];
    const { readFileSync } = await import("node:fs");
    const layerPinsFile = `${$cli.paths.root}/layers/data-access/pins.json`;
    const layerPins: Record<string, unknown> =
      JSON.parse(readFileSync(layerPinsFile, "utf8")).stages?.[stage] ?? {};
    for (const [fn, pin] of Object.entries(layerPins)) {
      if (!dataAccessConsumers.includes(fn)) {
        throw new Error(`${layerPinsFile}: ${stage}.${fn}는 data-access Layer를 쓰는 함수가 아니다`);
      }
      if (pin !== "keep" && pin !== "published" && !(Number.isSafeInteger(pin) && (pin as number) > 0)) {
        throw new Error(`${layerPinsFile}: ${stage}.${fn}는 "keep", "published" 또는 양의 정수여야 한다`);
      }
    }
    const dataAccessConfig = (fn: string) => {
      if (!dataAccessConsumers.includes(fn)) throw new Error(`${fn}는 data-access Layer 소비 함수 목록에 없다`);
      const pin = layerPins[fn] ?? "keep";
      const config = {
        layers: [
          typeof pin === "number" ? $interpolate`${dataAccessLayer.layerArn}:${pin}` : dataAccessLayer.arn,
        ],
        nodejs: { ...nodejsConfig, esbuild: { external: ["data-access"] } },
      };
      if (pin !== "keep") return config;
      return {
        ...config,
        transform: {
          function: (_args: unknown, opts: { ignoreChanges?: string[] }) => {
            opts.ignoreChanges = [...(opts.ignoreChanges ?? []), "layers"];
          },
        },
      };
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
      ...dataAccessConfig("AuthFunction"),
    });

    // Weather Function
    const weatherFunction = new sst.aws.Function("WeatherFunction", {
      handler: "src/functions/weather/index.handler",
      memory: "256 MB" as const,
      timeout: "15 seconds" as const,
      permissions: [dynamoDbPermissions, ...safetyCachePermissions],
      environment: weatherEnv,
      ...dataAccessConfig("WeatherFunction"),
    });

    // Courses Function
    const coursesFunction = new sst.aws.Function("CoursesFunction", {
      handler: "src/functions/courses/index.handler",
      memory: "256 MB" as const,
      timeout: "10 seconds" as const,
      permissions: [...coursesDynamoDbPermissions, s3Permissions],
      environment: coursesEnv,
      ...dataAccessConfig("CoursesFunction"),
    });

    // User Function
    const userFunction = new sst.aws.Function("UserFunction", {
      handler: "src/functions/user/index.handler",
      memory: "256 MB" as const,
      timeout: "10 seconds" as const,
      permissions: [dynamoDbPermissions],
      environment: authEnv,
      ...dataAccessConfig("UserFunction"),
    });

    // Medical Function
    const medicalFunction = new sst.aws.Function("MedicalFunction", {
      handler: "src/functions/medical/index.handler",
      memory: "256 MB" as const,
      timeout: "15 seconds" as const,
      permissions: [dynamoDbPermissions, ...safetyCachePermissions],
      environment: medicalEnv,
      ...dataAccessConfig("MedicalFunction"),
    });

    // ==========================================================================
    // 도메인 Lambda (#52, D1): 업무 Route 23개를 도메인 4개로 나눈다.
    // 권한·환경 변수는 각 함수가 조립하는 포트가 실제로 호출하는 것만 준다(SR2).
    // 기존 5개 함수와 공유 권한은 #53에서 정리한다.
    // ==========================================================================
    const courseCatalogFunction = new sst.aws.Function("CourseCatalogFunction", {
      ...dataAccessConfig("CourseCatalogFunction"),
      handler: "services/course-catalog/handler.handler",
      memory: "256 MB",
      timeout: "10 seconds",
      environment: {
        COURSE_DATA_TABLE_NAME: tableNames.courseData,
        GPX_BUCKET_NAME: gpxBucketName,
      },
      permissions: [
        // CourseStore: get(GetItem), listAll(Scan)
        {
          actions: ["dynamodb:GetItem", "dynamodb:Scan"],
          resources: [dynamoDbArns.courseDataTable],
        },
        // GpxStore: getCoordinates(GetObject)
        { actions: ["s3:GetObject"], resources: [$interpolate`${gpxBucketArn}/*`] },
      ],
    });

    const userActivityFunction = new sst.aws.Function("UserActivityFunction", {
      ...dataAccessConfig("UserActivityFunction"),
      handler: "services/user-activity/handler.handler",
      memory: "256 MB",
      timeout: "10 seconds",
      environment: {
        COURSE_DATA_TABLE_NAME: tableNames.courseData,
        USER_COURSE_TABLE_NAME: tableNames.userCourse,
        USER_TABLE_NAME: tableNames.user,
      },
      permissions: [
        // CourseStore: get(GetItem), getMany(BatchGetItem)
        {
          actions: ["dynamodb:GetItem", "dynamodb:BatchGetItem"],
          resources: [dynamoDbArns.courseDataTable],
        },
        // UserCourseStore: 관심·최근 코스 조건부 쓰기와 삭제
        {
          actions: [
            "dynamodb:GetItem",
            "dynamodb:PutItem",
            "dynamodb:UpdateItem",
            "dynamodb:DeleteItem",
          ],
          resources: [dynamoDbArns.userCourseTable],
        },
        // UserCourseStore: 관심·최근 코스 페이지 조회(GSI 두 개만)
        {
          actions: ["dynamodb:Query"],
          resources: [
            $interpolate`${dynamoDbArns.userCourseTable}/index/usercourse_saved_at_index`,
            $interpolate`${dynamoDbArns.userCourseTable}/index/usercourse_updated_at_index`,
          ],
        },
        // WalkLog, UserLocationStore
        {
          actions: ["dynamodb:GetItem", "dynamodb:UpdateItem"],
          resources: [dynamoDbArns.userTable],
        },
      ],
    });

    const identityFunction = new sst.aws.Function("IdentityFunction", {
      ...dataAccessConfig("IdentityFunction"),
      handler: "services/identity/handler.handler",
      memory: "256 MB",
      timeout: "10 seconds",
      environment: {
        USER_TABLE_NAME: tableNames.user,
        USER_COURSE_TABLE_NAME: tableNames.userCourse,
        AUTH_DATA_TABLE_NAME: tableNames.authData,
        COGNITO_USER_POOL_ID: userPool.id,
        COGNITO_CLIENT_ID: userPoolClient.id,
      },
      permissions: [
        // UserProfileStore
        {
          actions: ["dynamodb:GetItem", "dynamodb:PutItem", "dynamodb:UpdateItem"],
          resources: [dynamoDbArns.userTable],
        },
        // UserProfileStore: 이메일로 찾기
        {
          actions: ["dynamodb:Query"],
          resources: [$interpolate`${dynamoDbArns.userTable}/index/EmailIndex`],
        },
        // UserCourseStore.getCounts만
        { actions: ["dynamodb:Query"], resources: [dynamoDbArns.userCourseTable] },
        // AuthTokenStore, PasswordCredentialStore
        {
          actions: ["dynamodb:GetItem", "dynamodb:Query", "dynamodb:UpdateItem"],
          resources: [dynamoDbArns.authDataTable],
        },
        // IdentityProvider: 공개 API(SignUp, InitiateAuth 등) 외에 관리자 API 두 개만
        {
          actions: ["cognito-idp:AdminConfirmSignUp", "cognito-idp:AdminUpdateUserAttributes"],
          resources: [userPool.arn],
        },
      ],
    });

    const safetyInfoFunction = new sst.aws.Function("SafetyInfoFunction", {
      ...dataAccessConfig("SafetyInfoFunction"),
      handler: "services/safety-info/handler.handler",
      memory: "256 MB",
      timeout: "15 seconds",
      environment: {
        KMA_API_KEY: weatherEnv.KMA_API_KEY,
        NMC_HOSPITAL_ENDPOINT: medicalEnv.NMC_HOSPITAL_ENDPOINT,
        NMC_HOSPITAL_KEY: medicalEnv.NMC_HOSPITAL_KEY,
        ...safetyCacheEnv,
      },
      permissions: safetyCachePermissions,
    });

    // ==========================================================================
    // Auth Routes
    // ==========================================================================
    api.route("POST /auth/register", identityFunction.arn);
    api.route("POST /auth/login", identityFunction.arn);
    api.route("POST /auth/refresh-token", identityFunction.arn);
    api.route("POST /auth/forgot-password/send", identityFunction.arn);
    api.route("POST /auth/forgot-password/verify", identityFunction.arn);

    api.route(
      "POST /auth/logout",
      identityFunction.arn,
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
      safetyInfoFunction.arn,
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
      safetyInfoFunction.arn,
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
      safetyInfoFunction.arn,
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
      courseCatalogFunction.arn,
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
      courseCatalogFunction.arn,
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
      courseCatalogFunction.arn,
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
      courseCatalogFunction.arn,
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
      identityFunction.arn,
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
      identityFunction.arn,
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
      identityFunction.arn,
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
      identityFunction.arn,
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
      userActivityFunction.arn,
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
      userActivityFunction.arn,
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
      userActivityFunction.arn,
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
      userActivityFunction.arn,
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
      userActivityFunction.arn,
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
      userActivityFunction.arn,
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
      userActivityFunction.arn,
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
      userActivityFunction.arn,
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
      userActivityFunction.arn,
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
      safetyInfoFunction.arn,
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
      // #43: 이번 배포가 발행한(또는 유지한) data-access Layer 버전. 고정 번호는 이 값에서 확인한다.
      dataAccessLayerVersion: dataAccessLayer.version,
      tables: tableNames,
    };
  },
});
