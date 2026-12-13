/**
 * #38 (F3, QR2.3) → #53 (D3): 코스 조회 Lambda(CourseCatalogFunction)가 COURSE_DATA에 쓰지 못하는지
 * sst.config.ts에서 확인한다. 기존 CoursesFunction은 #53에서 지웠다.
 * #55 (D13): 최근 본 코스 기록을 위해 USER_COURSE에는 조건부 UpdateItem만 허용한다.
 *
 * - sst.config.ts를 AWS 없이 평가해 함수에 붙는 IAM 문(statement)을 읽는다.
 * - 배포 후 실제 AccessDenied 확인은 이 테스트로 대신할 수 없다(PR 본문 참고).
 */
const { loadSstConfig } = require('../helpers/load-sst-config');

const ARN = 'arn:aws:dynamodb:ap-northeast-2:*:table';

const WRITE_ACTIONS = [
  'dynamodb:PutItem',
  'dynamodb:UpdateItem',
  'dynamodb:DeleteItem',
  'dynamodb:BatchWriteItem',
  'dynamodb:TransactWriteItems',
  'dynamodb:PartiQLInsert',
  'dynamodb:PartiQLUpdate',
  'dynamodb:PartiQLDelete',
];

const plain = (value) => JSON.parse(JSON.stringify(value));

/** 정책이 action을 resource에 허용하는지. 와일드카드 작업·리소스도 허용으로 본다. */
const matches = (pattern, value) =>
  new RegExp(
    `^${pattern
      .split('*')
      .map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
      .join('.*')}$`,
  ).test(value);
const allows = (statements, action, resource) =>
  statements.some(
    (s) =>
      s.actions.some((a) => matches(a, action)) && s.resources.some((r) => matches(r, resource)),
  );

describe.each([
  ['dev', 'ku-swt-dev-', 'ku-swt-dev-gpxbucket'],
  ['production', '', 'ku-swt-production-gpx'],
])('%s stage CourseCatalogFunction', (stage, prefix, bucket) => {
  const table = (name) => `${ARN}/${prefix}${name}`;
  const courseData = table('COURSE_DATA_TABLE');
  const bucketArn = `arn:aws:s3:::${bucket}`;
  let statements;
  let functions;

  beforeAll(async () => {
    ({ functions } = await loadSstConfig({ stage }));
    statements = plain(functions.CourseCatalogFunction.permissions);
  });

  test('기존 CoursesFunction은 더 이상 없다', () => {
    expect(functions).not.toHaveProperty('CoursesFunction');
  });

  test.each(WRITE_ACTIONS)('%s 를 COURSE_DATA와 그 인덱스에 허용하지 않는다 (QR2.3)', (action) => {
    expect(allows(statements, action, courseData)).toBe(false);
    expect(allows(statements, action, `${courseData}/index/any`)).toBe(false);
  });

  test('COURSE_DATA는 CourseStore가 쓰는 GetItem(findById)과 Scan(search)만 허용한다', () => {
    expect(allows(statements, 'dynamodb:GetItem', courseData)).toBe(true);
    expect(allows(statements, 'dynamodb:Scan', courseData)).toBe(true);
    for (const action of ['dynamodb:Query', 'dynamodb:BatchGetItem'])
      expect(allows(statements, action, courseData)).toBe(false);
    expect(allows(statements, 'dynamodb:Query', `${courseData}/index/any`)).toBe(false);
  });

  test('USER_COURSE는 기본 테이블 UpdateItem만 허용하고 다른 작업·GSI는 없다 (#55, D13)', () => {
    const userCourse = table('USER_COURSE_TABLE');
    expect(allows(statements, 'dynamodb:UpdateItem', userCourse)).toBe(true);
    for (const action of [
      'dynamodb:GetItem',
      'dynamodb:BatchGetItem',
      'dynamodb:Query',
      'dynamodb:Scan',
      ...WRITE_ACTIONS.filter((a) => a !== 'dynamodb:UpdateItem'),
    ])
      expect(allows(statements, action, userCourse)).toBe(false);
    for (const action of ['dynamodb:Query', 'dynamodb:UpdateItem'])
      expect(allows(statements, action, `${userCourse}/index/any`)).toBe(false);
    expect(functions.CourseCatalogFunction.environment.USER_COURSE_TABLE_NAME).toBe(
      `${prefix}USER_COURSE_TABLE`,
    );
  });

  test.each(['USER_TABLE', 'AUTH_DATA_TABLE'])('%s 에는 어떤 DynamoDB 권한도 없다', (name) => {
    for (const action of ['dynamodb:GetItem', 'dynamodb:Query', ...WRITE_ACTIONS]) {
      expect(allows(statements, action, table(name))).toBe(false);
      expect(allows(statements, action, `${table(name)}/index/any`)).toBe(false);
    }
  });

  test('SAFETY_CACHE·Cognito 권한이 없고 S3는 GPX 객체 읽기만 있다', () => {
    const json = JSON.stringify(statements);
    expect(json).not.toContain('SAFETY_CACHE');
    expect(json).not.toContain('cognito-idp');
    expect(json).not.toContain('ses:');
    expect(statements.filter((s) => s.actions.some((a) => a.startsWith('s3:')))).toEqual([
      { actions: ['s3:GetObject'], resources: [`${bucketArn}/*`] },
    ]);
    expect(allows(statements, 's3:PutObject', `${bucketArn}/gpx_files/x.gpx`)).toBe(false);
    expect(allows(statements, 's3:ListBucket', bucketArn)).toBe(false);
  });
});
