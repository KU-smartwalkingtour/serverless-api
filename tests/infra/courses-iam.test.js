/**
 * #38 (F3): Courses Lambda가 COURSE_DATA에 쓰기 권한을 갖지 않는지 sst.config.ts에서 확인한다.
 *
 * - sst.config.ts를 AWS 없이 평가해 각 Function에 붙는 IAM 문(statement)을 읽는다.
 * - 배포 후 실제 AccessDenied 확인은 이 테스트로 대신할 수 없다(PR 본문 참고).
 */
const { loadSstConfig } = require('../helpers/load-sst-config');

const ARN = 'arn:aws:dynamodb:ap-northeast-2:*:table';

const READ_ACTIONS = [
  'dynamodb:GetItem',
  'dynamodb:Query',
  'dynamodb:Scan',
  'dynamodb:BatchGetItem',
];
const WRITE_ACTIONS = [
  'dynamodb:PutItem',
  'dynamodb:UpdateItem',
  'dynamodb:DeleteItem',
  'dynamodb:BatchWriteItem',
];

const plain = (value) => JSON.parse(JSON.stringify(value));

// 정책이 action을 resource에 허용하는지. 이 설정은 Allow 문만 쓰고 resource에 '*' 이외 와일드카드는 table ARN 계정 자리와 index/* 뿐이다.
const allows = (statements, action, resource) =>
  statements.some(
    (s) =>
      s.actions.some((a) => a === action || a === 'dynamodb:*' || a === '*') &&
      s.resources.some((r) => r === resource || r === '*'),
  );

describe.each([
  ['dev', 'ku-swt-dev-', 'ku-swt-dev-gpxbucket'],
  ['production', '', 'ku-swt-production-gpx'],
])('%s stage', (stage, prefix, bucket) => {
  const courseData = `${ARN}/${prefix}COURSE_DATA_TABLE`;
  const courseDataIndex = `${courseData}/index/*`;
  const bucketArn = `arn:aws:s3:::${bucket}`;
  const tableArns = ['USER_TABLE', 'AUTH_DATA_TABLE', 'COURSE_DATA_TABLE', 'USER_COURSE_TABLE']
    .map((name) => `${ARN}/${prefix}${name}`);
  const sharedDynamoDbStatement = {
    actions: [
      'dynamodb:GetItem',
      'dynamodb:PutItem',
      'dynamodb:UpdateItem',
      'dynamodb:DeleteItem',
      'dynamodb:Query',
      'dynamodb:Scan',
      'dynamodb:BatchGetItem',
      'dynamodb:BatchWriteItem',
    ],
    resources: [...tableArns, ...tableArns.map((arn) => `${arn}/index/*`)],
  };
  let functions;

  beforeAll(async () => {
    ({ functions } = await loadSstConfig({ stage }));
  });

  describe('CoursesFunction의 COURSE_DATA 권한 (#38)', () => {
    test.each(WRITE_ACTIONS)('%s 를 COURSE_DATA와 그 인덱스에 허용하지 않는다', (action) => {
      const statements = plain(functions.CoursesFunction.permissions);
      expect(allows(statements, action, courseData)).toBe(false);
      expect(allows(statements, action, courseDataIndex)).toBe(false);
    });

    test.each(READ_ACTIONS)('%s 는 COURSE_DATA와 그 인덱스에 허용한다', (action) => {
      const statements = plain(functions.CoursesFunction.permissions);
      expect(allows(statements, action, courseData)).toBe(true);
      expect(allows(statements, action, courseDataIndex)).toBe(true);
    });

    test('나머지 테이블의 공유 권한과 stage GPX 버킷 읽기 권한이 있다', () => {
      const statements = plain(functions.CoursesFunction.permissions);
      const otherResources = sharedDynamoDbStatement.resources.filter(
        (r) => !r.startsWith(courseData),
      );
      for (const resource of otherResources) {
        for (const action of sharedDynamoDbStatement.actions) {
          expect(allows(statements, action, resource)).toBe(true);
        }
      }
      expect(statements).toContainEqual({
        actions: ['s3:GetObject'],
        resources: [bucketArn, `${bucketArn}/*`],
      });
    });
  });

  describe('다른 함수의 권한은 그대로다', () => {
    test.each(['AuthFunction', 'WeatherFunction', 'UserFunction', 'MedicalFunction'])(
      '%s 는 기존 공유 DynamoDB 권한을 그대로 가진다',
      (name) => {
        const statements = plain(functions[name].permissions);
        expect(statements[0]).toEqual(sharedDynamoDbStatement);
      },
    );

    test('AuthFunction의 SES·Cognito 권한도 그대로다', () => {
      const statements = plain(functions.AuthFunction.permissions);
      expect(statements.slice(1)).toEqual([
        { actions: ['ses:SendEmail', 'ses:SendRawEmail'], resources: ['*'] },
        { actions: ['cognito-idp:*'], resources: ['*'] },
      ]);
    });
  });
});
