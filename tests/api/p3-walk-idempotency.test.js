/**
 * #57 (D10, QR2.1, P3 1절): POST /user/stats/walk의 Idempotency-Key.
 * 핸들러 → LogWalk → DynamoWalkLog를 그대로 조립하고, DynamoDB는 조건식·트랜잭션을 실제로 평가하는
 * 가짜 테이블(aws-sdk-client-mock 위)로 바꾼다. AWS에는 요청하지 않는다(QR1.3).
 */
const {
  USER_ID,
  buildEvent,
  invoke,
  toSnapshot,
  useFixedClock,
} = require('../helpers/api-harness');
const { DynamoDBDocumentClient } = require('@aws-sdk/lib-dynamodb');
const { createFakeTables } = require('../contracts/support/fakeDynamoTable');

const { handler } = require('../../services/user-activity/handler');
const { TABLES } = require('../../src/config/dynamodb');

useFixedClock();

const route = 'POST /user/stats/walk';
const primaryIndex = { hashKey: 'user_id', rangeKey: 'sort_key' };
const KEY = '7b0e5f6a-8f1c-4c55-9d1e-3a2b1c0d9e8f';

let db;
beforeEach(() => {
  db = createFakeTables({
    client: DynamoDBDocumentClient,
    tables: {
      [TABLES.USER]: { primaryIndex },
      [TABLES.USER_COURSE]: { primaryIndex },
    },
  });
});
afterEach(() => db.restore());

const post = (distanceKm, headers = {}) =>
  invoke(handler, route, { body: { distance_km: distanceKm }, headers });
const statsRow = () =>
  db
    .table(TABLES.USER_COURSE)
    .items()
    .find((item) => item.sort_key === 'STATS');
const walkRows = () =>
  db
    .table(TABLES.USER_COURSE)
    .items()
    .filter((item) => item.sort_key.startsWith('WALK#'));
// invoke는 테스트 이름의 Route만 허용하므로 통계 확인은 이벤트를 직접 만든다.
const getStats = async () => toSnapshot(await handler(buildEvent('GET /user/stats')));

describe('POST /user/stats/walk', () => {
  test('QR2.1: 같은 키로 동시에 10번 보내도 누적 거리는 한 번만 늘고 10번 모두 같은 응답이다', async () => {
    db.table(TABLES.USER).put({
      user_id: USER_ID,
      sort_key: 'USER_ACTIVITY_ITEM',
      total_walk_distance_km: 10,
    });

    const responses = await Promise.all(
      Array.from({ length: 10 }, () => post(2.5, { 'idempotency-key': KEY })),
    );

    for (const res of responses) {
      expect(res.statusCode).toBe(200);
      expect(res.body).toEqual({
        message: '걷기 거리가 성공적으로 기록되었습니다.',
        new_total: 12.5,
      });
    }
    expect(walkRows()).toHaveLength(1);
    expect(statsRow()).toMatchObject({ total_walk_distance_km: 12.5 });
    expect((await getStats()).body).toMatchObject({ total_walk_distance_km: 12.5 });
  });

  test('재전송은 그 사이 다른 걷기가 있어도 처음과 같은 응답이다', async () => {
    const first = await post(1, { 'idempotency-key': 'a' });
    await post(2, { 'idempotency-key': 'b' });
    const retry = await post(1, { 'idempotency-key': 'a' });
    expect(retry).toEqual(first);
    expect(statsRow()).toMatchObject({ total_walk_distance_km: 3 });
  });

  test('409: 같은 키에 다른 거리를 보내면 거부하고 누적 거리는 그대로다', async () => {
    await post(1, { 'idempotency-key': KEY });
    const res = await post(5, { 'idempotency-key': KEY });
    expect(res.statusCode).toBe(409);
    expect(res.body.error.code).toBe('IDEMPOTENCY_KEY_CONFLICT');
    expect(statsRow()).toMatchObject({ total_walk_distance_km: 1 });
  });

  test.each([
    ['빈 값', ''],
    ['공백 포함', 'a b'],
    ['129자', 'k'.repeat(129)],
  ])('400: 형식이 잘못된 키(%s)는 거부하고 아무것도 쓰지 않는다', async (_case, key) => {
    const res = await post(1, { 'idempotency-key': key });
    expect(res.statusCode).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
    expect(db.table(TABLES.USER_COURSE).items()).toEqual([]);
  });

  test('100 km 초과는 기록하지 않는다(상태 코드는 기존 validateBody 동작을 따른다, #26)', async () => {
    const res = await post(100.5, { 'idempotency-key': KEY });
    expect(res.statusCode).not.toBe(200);
    expect(db.table(TABLES.USER_COURSE).items()).toEqual([]);
    await expect(post(100, { 'idempotency-key': KEY })).resolves.toMatchObject({
      statusCode: 200,
      body: { new_total: 100 },
    });
  });

  test('키가 없으면 기존처럼 매번 한 번씩 반영하고 경고 헤더를 붙인다(과도기, P3 8절)', async () => {
    const first = await post(1);
    const second = await post(1);
    expect(first.headers['X-Idempotency-Warning']).toMatch(/Idempotency-Key/);
    expect(second.body).toMatchObject({ new_total: 2 });
    expect(walkRows().map((row) => row.request_id)).toEqual([
      expect.stringMatching(/^server:/),
      expect.stringMatching(/^server:/),
    ]);
  });

  test('헤더 이름은 대소문자를 가리지 않는다', async () => {
    await post(1, { 'Idempotency-Key': KEY });
    const res = await post(1, { 'IDEMPOTENCY-KEY': KEY });
    expect(res.body).toMatchObject({ new_total: 1 });
    expect(res.headers).not.toHaveProperty('X-Idempotency-Warning');
  });
});
