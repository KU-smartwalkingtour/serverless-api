/**
 * #38 (F3): Courses Lambda가 COURSE_DATA에 쓰기 권한을 갖지 않는지 sst.config.ts에서 확인한다.
 *
 * - sst.config.ts를 AWS 없이 평가해 각 Function에 붙는 IAM 문(statement)을 읽는다.
 * - 배포 후 실제 AccessDenied 확인은 이 테스트로 대신할 수 없다(PR 본문 참고).
 */
const { loadSstConfig } = require('../helpers/load-sst-config');

const ARN = 'arn:aws:dynamodb:ap-northeast-2:*:table';
const COURSE_DATA = `${ARN}/COURSE_DATA_TABLE`;
const COURSE_DATA_INDEX = `${COURSE_DATA}/index/*`;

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

// #38 이전과 같은 공유 권한. 다른 함수는 이 권한을 그대로 가져야 한다.
const SHARED_DYNAMODB_STATEMENT = {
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
  resources: [
    `${ARN}/USER_TABLE`,
    `${ARN}/AUTH_DATA_TABLE`,
    COURSE_DATA,
    `${ARN}/USER_COURSE_TABLE`,
    `${ARN}/USER_TABLE/index/*`,
    `${ARN}/AUTH_DATA_TABLE/index/*`,
    COURSE_DATA_INDEX,
    `${ARN}/USER_COURSE_TABLE/index/*`,
  ],
};

const plain = (value) => JSON.parse(JSON.stringify(value));

// 정책이 action을 resource에 허용하는지. 이 설정은 Allow 문만 쓰고 resource에 '*' 이외 와일드카드는 table ARN 계정 자리와 index/* 뿐이다.
const allows = (statements, action, resource) =>
  statements.some(
    (s) =>
      s.actions.some((a) => a === action || a === 'dynamodb:*' || a === '*') &&
      s.resources.some((r) => r === resource || r === '*'),
  );

let functions;

beforeAll(async () => {
  ({ functions } = await loadSstConfig());
});

describe('CoursesFunction의 COURSE_DATA 권한 (#38)', () => {
  test.each(WRITE_ACTIONS)('%s 를 COURSE_DATA와 그 인덱스에 허용하지 않는다', (action) => {
    const statements = plain(functions.CoursesFunction.permissions);
    expect(allows(statements, action, COURSE_DATA)).toBe(false);
    expect(allows(statements, action, COURSE_DATA_INDEX)).toBe(false);
  });

  test.each(READ_ACTIONS)('%s 는 COURSE_DATA와 그 인덱스에 허용한다', (action) => {
    const statements = plain(functions.CoursesFunction.permissions);
    expect(allows(statements, action, COURSE_DATA)).toBe(true);
    expect(allows(statements, action, COURSE_DATA_INDEX)).toBe(true);
  });

  test('COURSE_DATA 이외 테이블 권한과 S3 권한은 바꾸지 않는다 (#53 몫)', () => {
    const statements = plain(functions.CoursesFunction.permissions);
    const otherResources = SHARED_DYNAMODB_STATEMENT.resources.filter(
      (r) => !r.startsWith(COURSE_DATA),
    );
    for (const resource of otherResources) {
      for (const action of SHARED_DYNAMODB_STATEMENT.actions) {
        expect(allows(statements, action, resource)).toBe(true);
      }
    }
    expect(statements).toContainEqual({
      actions: ['s3:GetObject'],
      resources: [
        'arn:aws:s3:::ku-smartwalkingtour-seoultrail-gpxstorage-bucket',
        'arn:aws:s3:::ku-smartwalkingtour-seoultrail-gpxstorage-bucket/*',
      ],
    });
  });
});

describe('다른 함수의 권한은 그대로다', () => {
  test.each(['AuthFunction', 'WeatherFunction', 'UserFunction', 'MedicalFunction'])(
    '%s 는 기존 공유 DynamoDB 권한을 그대로 가진다',
    (name) => {
      const statements = plain(functions[name].permissions);
      expect(statements[0]).toEqual(SHARED_DYNAMODB_STATEMENT);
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
