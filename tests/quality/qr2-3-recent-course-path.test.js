/**
 * #65 품질 시나리오 QR2.3 (Consistency, 기록 경로 통일). 보고서 8.2, TO_BE D1·D2·D3·D14, #55.
 *
 * 자극: 사용자가 코스 상세를 조회한다.
 * 응답 기준: 조회 기록은 UserCourseStore로 USER_COURSE에 남고 코스 데이터는 바뀌지 않는다.
 * 측정 기준: 최근 기록 쓰기 완료, GSI 반영 후 목록 확인(반영 시간은 #70 dev 실측),
 *           COURSE_DATA 쓰기 시도는 AccessDenied.
 *
 * 조립: CourseCatalog handler(상세·경로 조회)와 UserActivity handler(최근 목록)를 같은 가짜 DynamoDB에 붙인다.
 * GSI는 최종 일관성으로 흉내 낸다(settleIndexes 전까지 이전 상태). AccessDenied는 AWS 없이 확인할 수 없으므로
 * 두 함수가 이 흐름에서 실제로 보낸 명령을 sst.config.ts의 함수별 IAM 정책으로 평가한다.
 */
const { USER_ID, buildEvent, toSnapshot, useFixedClock } = require('../helpers/api-harness');
const { Readable } = require('stream');
const { mockClient } = require('aws-sdk-client-mock');
const { DynamoDBDocumentClient } = require('@aws-sdk/lib-dynamodb');
const { S3Client, GetObjectCommand } = require('@aws-sdk/client-s3');
const { createFakeTables } = require('../contracts/support/fakeDynamoTable');
const { loadSstConfig } = require('../helpers/load-sst-config');

const courseCatalog = require('../../services/course-catalog/handler');
const userActivity = require('../../services/user-activity/handler');
const { TABLES, GSI } = require('../../src/config/dynamodb');
const { COURSE_ID, courseItem, gpxXml } = require('../fixtures/courses');

useFixedClock();

const primaryIndex = { hashKey: 'user_id', rangeKey: 'sort_key' };
const NOW = '2026-12-01T03:00:00.000Z';

let db;
let s3;
beforeEach(() => {
  db = createFakeTables({
    client: DynamoDBDocumentClient,
    tables: {
      [TABLES.COURSE_DATA]: { primaryIndex: { hashKey: 'course_id' } },
      [TABLES.USER_COURSE]: {
        primaryIndex,
        globalIndexes: {
          [GSI.SAVED_COURSE]: { hashKey: 'user_id', rangeKey: 'saved_at' },
          [GSI.RECENT_COURSE]: { hashKey: 'user_id', rangeKey: 'updated_at' },
        },
        lagIndexes: true, // GSI는 최종 일관성이다
      },
    },
  });
  db.table(TABLES.COURSE_DATA).put(courseItem());
  s3 = mockClient(S3Client);
  s3.on(GetObjectCommand).callsFake(() => ({ Body: Readable.from([Buffer.from(gpxXml)]) }));
});
afterEach(() => {
  db.restore();
  s3.restore();
});

const call = async (handler, routeKey, pathParameters) =>
  toSnapshot(await handler(buildEvent(routeKey, { pathParameters })));
const viewDetail = () =>
  call(courseCatalog.handler, 'GET /courses/{courseId}', { courseId: COURSE_ID });
const viewRoute = () =>
  call(courseCatalog.handler, 'GET /courses/{courseId}/coordinates', { courseId: COURSE_ID });
const listRecent = () => call(userActivity.handler, 'GET /user/courses/recent-courses');
const recentRows = () =>
  db
    .table(TABLES.USER_COURSE)
    .items()
    .filter((i) => i.user_id === USER_ID && i.sort_key.startsWith('RECENT#'));
const courseDataSnapshot = () => JSON.stringify(db.table(TABLES.COURSE_DATA).items());

describe('QR2.3 코스 상세 조회 → USER_COURSE 기록 → 최근 목록', () => {
  test('측정 기준: 기록 쓰기 완료 → GSI 반영 전에는 목록에 없을 수 있고, 반영 후 목록에 보인다', async () => {
    const before = courseDataSnapshot();
    const detail = await viewDetail();
    expect(detail.statusCode).toBe(200);

    // 응답 전에 쓰기가 끝났다(D14: await 후 응답)
    expect(recentRows()).toEqual([
      {
        user_id: USER_ID,
        sort_key: `RECENT#${COURSE_ID}`,
        course_id: COURSE_ID,
        viewed_at: NOW,
        updated_at: NOW,
      },
    ]);

    // 최종 일관성: 반영 전 목록은 비어 있다
    const stale = await listRecent();
    expect(stale.statusCode).toBe(200);
    expect(JSON.stringify(stale.body)).not.toContain(COURSE_ID);

    await db.table(TABLES.USER_COURSE).settleIndexes();
    const fresh = await listRecent();
    expect(fresh.statusCode).toBe(200);
    expect(JSON.stringify(fresh.body)).toContain(COURSE_ID);

    // 코스 데이터는 바뀌지 않는다
    expect(courseDataSnapshot()).toBe(before);
  });

  test('경로 조회도 같은 기록을 갱신하고, 기록은 하나로 유지된다', async () => {
    await viewDetail();
    jest.setSystemTime(new Date('2026-12-01T03:05:00.000Z'));
    try {
      expect((await viewRoute()).statusCode).toBe(200);
    } finally {
      jest.setSystemTime(new Date(NOW));
    }
    expect(recentRows()).toHaveLength(1);
    expect(recentRows()[0]).toMatchObject({
      viewed_at: NOW,
      updated_at: '2026-12-01T03:05:00.000Z',
    });
  });

  test('없는 코스를 조회하면 기록을 남기지 않는다', async () => {
    const res = await call(courseCatalog.handler, 'GET /courses/{courseId}', {
      courseId: 'no_such_course',
    });
    expect(res.statusCode).toBe(404);
    expect(recentRows()).toEqual([]);
  });
});

describe('QR2.3 COURSE_DATA 쓰기는 AccessDenied (함수별 IAM 정책으로 평가)', () => {
  const ACTION = {
    GetCommand: 'dynamodb:GetItem',
    BatchGetCommand: 'dynamodb:BatchGetItem',
    PutCommand: 'dynamodb:PutItem',
    UpdateCommand: 'dynamodb:UpdateItem',
    DeleteCommand: 'dynamodb:DeleteItem',
    QueryCommand: 'dynamodb:Query',
    ScanCommand: 'dynamodb:Scan',
    BatchWriteCommand: 'dynamodb:BatchWriteItem',
    TransactWriteCommand: 'dynamodb:TransactWriteItems',
  };
  const COURSE_DATA_WRITES = [
    'dynamodb:PutItem',
    'dynamodb:UpdateItem',
    'dynamodb:DeleteItem',
    'dynamodb:BatchWriteItem',
    'dynamodb:TransactWriteItems',
  ];
  const matches = (pattern, value) =>
    new RegExp(
      `^${pattern
        .split('*')
        .map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
        .join('.*')}$`,
    ).test(value);
  const allows = (permissions, action, resource) =>
    permissions.some(
      (s) =>
        s.actions.some((a) => matches(a, action)) && s.resources.some((r) => matches(r, resource)),
    );

  let functions;
  let arnOf;
  beforeAll(async () => {
    const config = await loadSstConfig({ stage: 'dev' });
    functions = JSON.parse(JSON.stringify(config.functions));
    // 테스트 환경의 테이블 이름 → dev stage의 테이블 ARN
    const names = config.outputs.tables;
    const byLocal = {
      [TABLES.COURSE_DATA]: names.courseData,
      [TABLES.USER_COURSE]: names.userCourse,
      [TABLES.USER]: names.user,
    };
    arnOf = (tableName, indexName) =>
      `arn:aws:dynamodb:ap-northeast-2:*:table/${byLocal[tableName]}` +
      (indexName ? `/index/${indexName}` : '');
  });

  /** 가짜 테이블이 받은 명령 → [action, resource] (트랜잭션·배치는 항목마다) */
  const requests = () =>
    db.mock.calls().flatMap((call) => {
      const command = call.args[0];
      const action = ACTION[command.constructor.name];
      const input = command.input;
      if (input.RequestItems) return Object.keys(input.RequestItems).map((t) => [action, arnOf(t)]);
      if (input.TransactItems)
        return input.TransactItems.map((e) => [action, arnOf(Object.values(e)[0].TableName)]);
      return [[action, arnOf(input.TableName, input.IndexName)]];
    });

  test('상세·경로 조회(CourseCatalog)와 최근 목록(UserActivity)이 보낸 명령은 모두 각 함수 IAM이 허용한다', async () => {
    await viewDetail();
    await viewRoute();
    const catalogRequests = requests();
    db.mock.resetHistory();
    await db.table(TABLES.USER_COURSE).settleIndexes();
    await listRecent();
    const activityRequests = requests();

    expect(catalogRequests.length).toBeGreaterThan(0);
    for (const [action, resource] of catalogRequests)
      expect([
        action,
        resource,
        allows(functions.CourseCatalogFunction.permissions, action, resource),
      ]).toEqual([action, resource, true]);
    for (const [action, resource] of activityRequests)
      expect([
        action,
        resource,
        allows(functions.UserActivityFunction.permissions, action, resource),
      ]).toEqual([action, resource, true]);

    // 이 흐름은 COURSE_DATA에 쓰지 않는다
    const courseDataArn = arnOf(TABLES.COURSE_DATA);
    for (const [action, resource] of [...catalogRequests, ...activityRequests]) {
      if (resource === courseDataArn) expect(COURSE_DATA_WRITES).not.toContain(action);
    }
  });

  test.each(['CourseCatalogFunction', 'UserActivityFunction', 'IdentityFunction'])(
    '%s가 COURSE_DATA에 쓰려 하면 IAM이 거부한다(AccessDenied)',
    (fn) => {
      for (const action of COURSE_DATA_WRITES) {
        expect([
          action,
          allows(functions[fn].permissions, action, arnOf(TABLES.COURSE_DATA)),
        ]).toEqual([action, false]);
      }
    },
  );
});
