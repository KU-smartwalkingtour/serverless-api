/**
 * #49에서 추가한 포트의 공통 계약 (PORT_CONTRACTS.md 1절). 메모리와 DynamoDB 구현에 같은 검사를 적용한다.
 *
 *   WalkLog.recordOnce / getStats (#57): STATS(USER_COURSE)가 없으면 옛 활동 행(USER_TABLE)의 누적값을 읽고,
 *     첫 기록은 그 값에서 이어 더한다. 옛 행에는 쓰지 않는다. 누적값 속성이 없으면(위치만 저장 포함) 0,
 *     음수·숫자가 아닌 값·명시적 null은 조회·쓰기 모두 DataIntegrityError(덮어쓰지 않음).
 *     km는 0 초과 100 이하만 받는다. 멱등 규칙 자체는 walkLog.contract.js가 검사한다
 *   UserLocationStore.updateCoordinates({ userId, latitude, longitude, at }) → void
 *     활동 행에 위치와 갱신 시각만 쓰고 누적 거리는 유지한다
 *   AuthTokenStore.revokeAll({ userId, at }) → { revoked }  미폐기 TOKEN# 행만 폐기한다
 *   PasswordCredentialStore.getHash(userId) → string|null, updateHash({ userId, passwordHash, at })
 *
 * 하네스: makeHarness() → { walkLog, userLocationStore, authTokenStore, passwordCredentialStore,
 *   seed: { activity(row), stats(row), token(row), password(row) },
 *   inspect: { activity(userId), stats(userId), tokens(userId) }, cleanup? }
 * seed·inspect는 실제 저장 형식(USER_TABLE·USER_COURSE·AUTH_DATA 행)으로 읽고 쓴다.
 */
const { useHarness } = require('./support/contract');

const USER = 'user-a';
const OTHER = 'user-b';
const T1 = '2026-12-01T09:00:00.000Z';
const T2 = '2026-12-01T10:00:00.000Z';
const INTEGRITY = { name: 'DataIntegrityError' };

function describeUserActivityPortsContract(name, makeHarness) {
  describe(`#49 추가 포트 계약: ${name}`, () => {
    const setup = useHarness(makeHarness);

    describe('WalkLog: 옛 활동 행과 STATS (#57)', () => {
      const walk = (requestId, km, walkedAt, userId = USER) => ({
        userId,
        requestId,
        km,
        walkedAt,
      });

      test('기록이 없으면 0에서 시작해 누적하고, 같은 요청은 한 번만 더한다', async () => {
        const { walkLog } = await setup();
        await expect(walkLog.recordOnce(walk('r1', 1.5, T1))).resolves.toEqual({ new_total: 1.5 });
        await expect(walkLog.recordOnce(walk('r1', 1.5, T2))).resolves.toEqual({ new_total: 1.5 });
        await expect(walkLog.recordOnce(walk('r2', 1.5, T2))).resolves.toEqual({ new_total: 3 });
        await expect(walkLog.getStats(USER)).resolves.toEqual({
          user_id: USER,
          total_walk_distance_km: 3,
          updated_at: T2,
        });
        await expect(walkLog.getStats(OTHER)).resolves.toEqual({
          user_id: OTHER,
          total_walk_distance_km: 0,
          updated_at: null,
        });
      });

      test('STATS가 없으면 옛 활동 행의 누적값과 갱신 시각을 보여 주고, 첫 기록은 그 값에서 이어 더한다', async () => {
        const { walkLog, seed, inspect } = await setup();
        await seed.activity({ user_id: USER, total_walk_distance_km: 12.5, updated_at: T1 });
        await expect(walkLog.getStats(USER)).resolves.toEqual({
          user_id: USER,
          total_walk_distance_km: 12.5,
          updated_at: T1,
        });

        await expect(walkLog.recordOnce(walk('r1', 2, T2))).resolves.toEqual({ new_total: 14.5 });
        await expect(walkLog.getStats(USER)).resolves.toEqual({
          user_id: USER,
          total_walk_distance_km: 14.5,
          updated_at: T2,
        });
        // 옛 행은 읽기만 한다. 이후 기록은 STATS에만 쌓인다.
        expect(await inspect.activity(USER)).toMatchObject({
          total_walk_distance_km: 12.5,
          updated_at: T1,
        });
        expect(await inspect.stats(USER)).toMatchObject({ total_walk_distance_km: 14.5 });
      });

      test('STATS가 생긴 뒤에는 옛 활동 행이 바뀌어도(위치 저장) 누적값·갱신 시각에 영향이 없다', async () => {
        const { walkLog, userLocationStore, seed } = await setup();
        await seed.activity({ user_id: USER, total_walk_distance_km: 5, updated_at: T1 });
        await walkLog.recordOnce(walk('r1', 1, T1));
        await userLocationStore.updateCoordinates({
          userId: USER,
          latitude: 37.5,
          longitude: 127,
          at: T2,
        });
        await expect(walkLog.getStats(USER)).resolves.toEqual({
          user_id: USER,
          total_walk_distance_km: 6,
          updated_at: T1,
        });
      });

      test('위치만 저장된 활동 행: 통계는 0 km와 행의 갱신 시각, 기록은 0에서 시작하고 위치를 지우지 않는다', async () => {
        const { walkLog, userLocationStore, inspect } = await setup();
        await userLocationStore.updateCoordinates({
          userId: USER,
          latitude: 37.5,
          longitude: 127,
          at: T1,
        });
        await expect(walkLog.getStats(USER)).resolves.toEqual({
          user_id: USER,
          total_walk_distance_km: 0,
          updated_at: T1,
        });
        await expect(walkLog.recordOnce(walk('r1', 2, T2))).resolves.toEqual({ new_total: 2 });
        expect(await inspect.activity(USER)).toMatchObject({
          latitude: 37.5,
          longitude: 127,
          updated_at: T1,
        });
      });

      test.each([-1, 'abc', '12.5', null])(
        '손상된 옛 누적값(%j): getStats와 recordOnce 모두 DataIntegrityError이고 아무것도 쓰지 않는다',
        async (corrupted) => {
          const { walkLog, seed, inspect } = await setup();
          const row = { user_id: USER, total_walk_distance_km: corrupted, updated_at: T1 };
          await seed.activity(row);

          await expect(walkLog.getStats(USER)).rejects.toMatchObject(INTEGRITY);
          await expect(walkLog.recordOnce(walk('r1', 1, T2))).rejects.toMatchObject(INTEGRITY);
          expect(await inspect.activity(USER)).toMatchObject({
            total_walk_distance_km: corrupted,
            updated_at: T1,
          });
          expect(await inspect.stats(USER)).toBeUndefined();
        },
      );

      test('#69처럼 version 없이 옮긴 STATS도 읽고 이어 더하며, 동시에 와도 한 번씩만 더한다', async () => {
        const { walkLog, seed, inspect } = await setup();
        await seed.stats({ user_id: USER, sort_key: 'STATS', total_walk_distance_km: 8 });
        await expect(walkLog.getStats(USER)).resolves.toEqual({
          user_id: USER,
          total_walk_distance_km: 8,
          updated_at: null,
        });
        const results = await Promise.all([
          walkLog.recordOnce(walk('r1', 1, T1)),
          walkLog.recordOnce(walk('r2', 2, T2)),
        ]);
        expect(results.map((r) => r.new_total).sort((a, b) => a - b)).toEqual([9, 11]);
        expect(await inspect.stats(USER)).toMatchObject({ total_walk_distance_km: 11 });
      });

      test('0은 정상 누적값이다', async () => {
        const { walkLog, seed } = await setup();
        await seed.activity({ user_id: USER, total_walk_distance_km: 0, updated_at: T1 });
        await expect(walkLog.getStats(USER)).resolves.toMatchObject({ total_walk_distance_km: 0 });
        await expect(walkLog.recordOnce(walk('r1', 0.5, T2))).resolves.toEqual({
          new_total: 0.5,
        });
      });

      test('recordOnce는 0 초과 100 km 이하 유한한 거리만 받고 아무것도 쓰지 않는다', async () => {
        const { walkLog, seed, inspect } = await setup();
        await seed.activity({ user_id: USER, total_walk_distance_km: 5, updated_at: T1 });
        for (const km of ['1', Number.NaN, Infinity, 0, -2.5, undefined, 100.01]) {
          await expect(walkLog.recordOnce(walk('r1', km, T2))).rejects.toMatchObject({
            name: 'ValidationError',
          });
        }
        expect(await inspect.stats(USER)).toBeUndefined();
        expect(await inspect.activity(USER)).toMatchObject({
          total_walk_distance_km: 5,
          updated_at: T1,
        });
        await expect(walkLog.recordOnce(walk('r1', 100, T2))).resolves.toEqual({ new_total: 105 });
      });
    });

    describe('UserLocationStore.updateCoordinates', () => {
      test('행이 없으면 만들고, 있으면 위치와 갱신 시각만 바꾸며 누적 거리를 유지한다', async () => {
        const { userLocationStore, seed, inspect } = await setup();
        await userLocationStore.updateCoordinates({
          userId: OTHER,
          latitude: 1,
          longitude: 2,
          at: T1,
        });
        expect(await inspect.activity(OTHER)).toMatchObject({
          latitude: 1,
          longitude: 2,
          updated_at: T1,
        });

        await seed.activity({ user_id: USER, total_walk_distance_km: 7, updated_at: T1 });
        await userLocationStore.updateCoordinates({
          userId: USER,
          latitude: 37.1,
          longitude: 127.2,
          at: T2,
        });
        expect(await inspect.activity(USER)).toMatchObject({
          total_walk_distance_km: 7,
          latitude: 37.1,
          longitude: 127.2,
          updated_at: T2,
        });
      });
    });

    describe('AuthTokenStore.revokeAll', () => {
      test('해당 사용자의 미폐기 TOKEN# 행만 폐기하고 이미 폐기된 시각과 다른 행은 그대로 둔다', async () => {
        const { authTokenStore, seed, inspect } = await setup();
        await seed.token({ user_id: USER, sort_key: 'TOKEN#a' });
        await seed.token({ user_id: USER, sort_key: 'TOKEN#b', revoked_at: T1 });
        await seed.token({ user_id: USER, sort_key: 'TOKEN#c' });
        await seed.token({ user_id: USER, sort_key: 'PASSWORD_ITEM', password_hash: 'h' });
        await seed.token({ user_id: OTHER, sort_key: 'TOKEN#z' });

        await expect(authTokenStore.revokeAll({ userId: USER, at: T2 })).resolves.toEqual({
          revoked: 2,
        });

        expect(await inspect.tokens(USER)).toEqual([
          { user_id: USER, sort_key: 'PASSWORD_ITEM', password_hash: 'h' },
          { user_id: USER, sort_key: 'TOKEN#a', revoked_at: T2 },
          { user_id: USER, sort_key: 'TOKEN#b', revoked_at: T1 },
          { user_id: USER, sort_key: 'TOKEN#c', revoked_at: T2 },
        ]);
        expect(await inspect.tokens(OTHER)).toEqual([{ user_id: OTHER, sort_key: 'TOKEN#z' }]);
        // 다시 불러도 같은 상태다.
        await expect(authTokenStore.revokeAll({ userId: USER, at: T2 })).resolves.toEqual({
          revoked: 0,
        });
      });
    });

    describe('PasswordCredentialStore', () => {
      test('행이 없거나 해시가 비어 있으면 null, 변경은 사용자별로 해시를 덮어쓴다', async () => {
        const { passwordCredentialStore: store, seed } = await setup();
        await expect(store.getHash(USER)).resolves.toBeNull();
        await seed.password({ user_id: OTHER, sort_key: 'PASSWORD_ITEM', password_hash: '' });
        await expect(store.getHash(OTHER)).resolves.toBeNull();

        await store.updateHash({ userId: USER, passwordHash: 'hash-1', at: T1 });
        await store.updateHash({ userId: USER, passwordHash: 'hash-2', at: T2 });
        await expect(store.getHash(USER)).resolves.toBe('hash-2');
        await expect(store.getHash(OTHER)).resolves.toBeNull();
      });
    });
  });
}

module.exports = { describeUserActivityPortsContract };
