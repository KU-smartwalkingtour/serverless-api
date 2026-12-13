/**
 * #65 품질 시나리오 QR2.1 (Consistency, 멱등성). 보고서 8.2, P3 1절, TO_BE D11(걷기 기록).
 *
 * 자극: 모바일 클라이언트가 같은 걷기 기록 요청을 네트워크 오류로 재전송한다(동시 요청 포함).
 * 응답 기준: 한 번만 반영하고 같은 결과를 돌려준다.
 * 측정 기준: 같은 Idempotency-Key로 동시에 10회 보내도 누적 거리 증가 1회.
 *
 * 조립: UserActivity handler → LogWalk → DynamoWalkLog를 그대로 쓰고, DynamoDB는 조건식과 트랜잭션을
 * 실제로 평가하는 가짜 테이블로 바꾼다. 명령마다 원자적으로 적용하고 동시 요청은 겹쳐 보낸다.
 * 실제 DynamoDB의 경합은 scripts/measure/walk-idempotency.js로 dev에서 잰다(docs/operations/QUALITY_SCENARIOS.md).
 */
const { USER_ID, buildEvent, toSnapshot, useFixedClock } = require('../helpers/api-harness');
const { DynamoDBDocumentClient } = require('@aws-sdk/lib-dynamodb');
const { TransactionCanceledException } = require('@aws-sdk/client-dynamodb');
const { createFakeTables } = require('../contracts/support/fakeDynamoTable');

const { handler } = require('../../services/user-activity/handler');
const { TABLES } = require('../../src/config/dynamodb');

useFixedClock();

const primaryIndex = { hashKey: 'user_id', rangeKey: 'sort_key' };

let db;
beforeEach(() => {
  db = createFakeTables({
    client: DynamoDBDocumentClient,
    tables: { [TABLES.USER]: { primaryIndex }, [TABLES.USER_COURSE]: { primaryIndex } },
  });
});
afterEach(() => db.restore());

const post = async (distanceKm, key) =>
  toSnapshot(
    await handler(
      buildEvent('POST /user/stats/walk', {
        body: { distance_km: distanceKm },
        headers: key ? { 'idempotency-key': key } : {},
      }),
    ),
  );
const total = async () =>
  toSnapshot(await handler(buildEvent('GET /user/stats'))).body.total_walk_distance_km;
const walkRows = () =>
  db
    .table(TABLES.USER_COURSE)
    .items()
    .filter((i) => i.user_id === USER_ID && i.sort_key.startsWith('WALK#'));
const times = (n, fn) => Promise.all(Array.from({ length: n }, (_, i) => fn(i)));

describe('QR2.1 같은 Idempotency-Key 동시 10회 → 누적 증가 1회', () => {
  test('측정 기준: 누적 증가 1회, 기록 1건, 10개 응답 모두 같다', async () => {
    const responses = await times(10, () => post(2.5, 'qr21-same-key'));
    expect(responses.map((r) => r.statusCode)).toEqual(Array(10).fill(200));
    expect(new Set(responses.map((r) => JSON.stringify(r.body))).size).toBe(1);
    expect(walkRows()).toHaveLength(1);
    expect(await total()).toBe(2.5);
  });

  test('대조군: 서로 다른 키 동시 10회는 10번 모두 반영된다(갱신 유실 없음)', async () => {
    const responses = await times(10, (i) => post(1, `qr21-key-${i}`));
    expect(responses.map((r) => r.statusCode)).toEqual(Array(10).fill(200));
    expect(walkRows()).toHaveLength(10);
    expect(await total()).toBe(10);
  });

  test('같은 키 동시 10회와 다른 키 요청이 섞여도 각 키는 한 번씩만 반영된다', async () => {
    await Promise.all([
      times(10, () => post(2, 'qr21-a')),
      times(10, () => post(3, 'qr21-b')),
      post(4, 'qr21-c'),
    ]);
    expect(walkRows()).toHaveLength(3);
    expect(await total()).toBe(9);
  });

  test('같은 키에 다른 거리를 보내면 409이고 누적 거리는 그대로다', async () => {
    await post(2.5, 'qr21-conflict');
    const res = await post(9, 'qr21-conflict');
    expect(res.statusCode).toBe(409);
    expect(await total()).toBe(2.5);
  });

  test('트랜잭션이 실패한 요청을 재전송하면 그때 한 번만 반영된다', async () => {
    db.failNextTransaction(
      new TransactionCanceledException({
        message: 'Transaction cancelled [ThrottlingError]',
        CancellationReasons: [{ Code: 'ThrottlingError' }, { Code: 'None' }],
        $metadata: {},
      }),
    );
    const failed = await post(2.5, 'qr21-retry');
    expect(failed.statusCode).toBeGreaterThanOrEqual(500);
    expect(walkRows()).toHaveLength(0);
    const retried = await times(10, () => post(2.5, 'qr21-retry'));
    expect(retried.map((r) => r.statusCode)).toEqual(Array(10).fill(200));
    expect(walkRows()).toHaveLength(1);
    expect(await total()).toBe(2.5);
  });
});
