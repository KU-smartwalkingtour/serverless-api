/**
 * WalkLog 포트 계약 (PORT_CONTRACTS.md 1절).
 *
 * 포트 (#115):
 *   getStats(userId) → { user_id, total_walk_distance_km, updated_at }
 *   recordOnce({ userId, requestId, km, walkedAt })
 *     → { new_total }
 *
 * 같은 요청(같은 userId·requestId·내용)은 한 번만 반영하고, 다시 오면 처음 결과를 돌려준다.
 * 같은 requestId에 다른 내용(km, walkedAt)이 오면 ConflictError다.
 * requestId는 사용자 안에서만 유일하면 된다. 입력 검증(km 범위 등)은 유스케이스가 먼저 한다.
 *
 * 하네스: makeHarness() → { store, inspect?, simulate?, cleanup? }
 *
 *   inspect.walkCount(userId, requestId), inspect.totalKm(userId)는 실제 저장 상태를 읽는다.
 * 능력(DynamoDB 구현에서만 의미 있는 검사):
 *   'transaction'  simulate.failNextWrite(): 다음 쓰기(TransactWriteItems) 한 번을 실패시킨다
 */
const { DYNAMO_ONLY, testForDynamo, useHarness } = require('./support/contract');

const USER = 'user-a';
const OTHER_USER = 'user-b';
const WALKED_AT = '2026-12-01T09:00:00.000Z';

const walk = (requestId, km, overrides = {}) => ({
  userId: USER,
  requestId,
  km,
  walkedAt: WALKED_AT,
  ...overrides,
});

function describeWalkLogContract(name, makeHarness, adapter) {
  describe(`WalkLog 계약: ${name}`, () => {
    const setup = useHarness(makeHarness);

    test('getStats: 기록이 없으면 거리 0과 갱신 시각 null을 반환한다', async () => {
      const { store } = await setup();
      await expect(store.getStats(USER)).resolves.toEqual({
        user_id: USER,
        total_walk_distance_km: 0,
        updated_at: null,
      });
    });

    test('getStats: 사용자별로 누적하고 중복 요청은 갱신 시각도 바꾸지 않는다', async () => {
      const { store } = await setup();
      const walkedAt = '2026-12-02T09:00:00.000Z';
      await store.recordOnce(walk('a', 1));
      await store.recordOnce(walk('b', 2.5, { walkedAt }));
      await store.recordOnce(walk('a', 1));
      await store.recordOnce(walk('c', 9, { userId: OTHER_USER }));
      await expect(store.getStats(USER)).resolves.toEqual({
        user_id: USER,
        total_walk_distance_km: 3.5,
        updated_at: walkedAt,
      });
    });

    test('처음 받은 요청은 기록하고 POST 응답의 new_total만 반환한다', async () => {
      const { store } = await setup();

      await expect(store.recordOnce(walk('r1', 1.5))).resolves.toEqual({
        new_total: 1.5,
      });
    });

    test('서로 다른 요청은 누적 거리에 모두 더한다', async () => {
      const { store } = await setup();

      await store.recordOnce(walk('r1', 1.5));
      const result = await store.recordOnce(walk('r2', 2.25));

      expect(result.new_total).toBe(3.75);
    });

    test('같은 요청은 한 번만 반영: 같은 requestId·같은 내용을 다시 보내면 처음 결과를 돌려주고 누적 거리는 그대로다', async () => {
      const { store } = await setup();

      const first = await store.recordOnce(walk('r1', 1.5));
      const retry = await store.recordOnce(walk('r1', 1.5));
      const next = await store.recordOnce(walk('r2', 1));

      expect(retry).toEqual(first);
      expect(await store.recordOnce(walk('r1', 1.5))).toEqual(first);
      expect(next.new_total).toBe(2.5);
    });

    test('같은 요청은 한 번만 반영: 같은 요청이 동시에 두 번 와도 한 번만 더한다', async () => {
      const { store } = await setup();

      const results = await Promise.allSettled([
        store.recordOnce(walk('r1', 1.5)),
        store.recordOnce(walk('r1', 1.5)),
      ]);
      const next = await store.recordOnce(walk('r2', 1));

      expect(results.filter((result) => result.status === 'fulfilled').length).toBeGreaterThan(0);
      expect(next.new_total).toBe(2.5);
    });

    test.each([
      ['km', { km: 3 }],
      ['walkedAt', { walkedAt: '2026-12-01T10:00:00.000Z' }],
    ])(
      '같은 ID에 다른 내용은 충돌: %s가 다르면 ConflictError로 거부하고 누적 거리는 그대로다',
      async (_field, change) => {
        const { store } = await setup();
        await store.recordOnce(walk('r1', 1.5));

        await expect(store.recordOnce(walk('r1', 1.5, change))).rejects.toMatchObject({
          name: 'ConflictError',
        });

        const next = await store.recordOnce(walk('r2', 1));
        expect(next.new_total).toBe(2.5);
      },
    );

    test('사용자마다 누적 거리와 requestId를 따로 관리한다', async () => {
      const { store } = await setup();

      await store.recordOnce(walk('r1', 1.5));
      const other = await store.recordOnce(walk('r1', 4, { userId: OTHER_USER }));

      expect(other).toEqual({
        new_total: 4,
      });
    });

    testForDynamo(adapter)(
      `${DYNAMO_ONLY} 기록·누적 갱신은 트랜잭션: 쓰기가 실패하면 둘 다 반영되지 않고, 같은 요청을 다시 보내면 한 번만 반영한다`,
      async () => {
        const { store, inspect, simulate } = await setup();
        await store.recordOnce(walk('r1', 1.5));

        simulate.failNextWrite();
        await expect(store.recordOnce(walk('r2', 2))).rejects.toThrow();

        expect(await inspect.walkCount(USER, 'r2')).toBe(0);
        expect(await inspect.totalKm(USER)).toBe(1.5);

        const retry = await store.recordOnce(walk('r2', 2));
        expect(await inspect.walkCount(USER, 'r2')).toBe(1);
        expect(await inspect.totalKm(USER)).toBe(3.5);
        expect(retry.new_total).toBe(3.5);
      },
    );
  });
}

module.exports = { describeWalkLogContract };
