/**
 * SafetyCache 포트 계약 (PORT_CONTRACTS.md 1절).
 *
 * 포트:
 *   get(key)                       → value | null   만료 항목은 DynamoDB TTL 삭제 여부와 관계없이 miss
 *   put({ key, value, expiresAt }) → void           expiresAt(UTC ISO 8601)을 검증해 저장. TTL 속성 변환은 어댑터 내부
 *
 * 만료 판단은 "지금 >= expiresAt"이면 miss다. 지금 시각은 하네스가 넘기는 now()로 정한다.
 * DynamoDB TTL은 만료 뒤 최대 며칠까지 항목을 남겨 둘 수 있으므로, 남아 있는 항목도 만료됐으면 miss여야 한다.
 *
 * 하네스: makeHarness({ now }) → { store, inspect, cleanup? }
 *   now()                지금 시각(epoch ms). 구현은 이 시계로 만료를 판단해야 한다.
 *   inspect.isStored(key) TTL 삭제 전처럼 항목이 저장소에 아직 남아 있으면 true
 *
 * 능력(DynamoDB 구현에서만 의미 있는 검사):
 *   'ttlAttribute'  inspect.ttlEpochSeconds(key): 저장된 TTL 속성 값
 */
const { DYNAMO_ONLY, testForDynamo, useHarness } = require('./support/contract');

const T0 = Date.parse('2026-12-01T09:00:00.000Z');
const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;
const iso = (ms) => new Date(ms).toISOString();

const fakeClock = (start) => {
  let current = start;
  return {
    now: () => current,
    set: (ms) => {
      current = ms;
    },
  };
};

function describeSafetyCacheContract(name, makeHarness, adapter) {
  describe(`SafetyCache 계약: ${name}`, () => {
    const setup = useHarness(makeHarness);

    test('없는 키는 null을 반환한다', async () => {
      const clock = fakeClock(T0);
      const { store } = await setup({ now: clock.now });

      await expect(store.get('weather:37.5:127.0')).resolves.toBeNull();
    });

    test('배열 응답은 순서와 모양을 유지한다', async () => {
      const { store } = await setup({ now: fakeClock(T0).now });
      const value = [{ time: '2100', temperature: '0' }, { time: '2200' }];
      await store.put({ key: 'weather:a', value, expiresAt: iso(T0 + MINUTE) });
      await expect(store.get('weather:a')).resolves.toEqual(value);
    });

    test('만료 전에는 저장한 값을 그대로 돌려준다', async () => {
      const clock = fakeClock(T0);
      const { store } = await setup({ now: clock.now });
      const value = { temperature: 3.5, sky: '맑음', items: [{ hour: 9, pm10: 30 }] };

      await store.put({ key: 'weather:a', value, expiresAt: iso(T0 + 10 * MINUTE) });
      clock.set(T0 + 9 * MINUTE);

      await expect(store.get('weather:a')).resolves.toEqual(value);
    });

    test('만료 항목은 TTL 삭제와 관계없이 miss: 만료 시각이 지나면 항목이 저장소에 남아 있어도 null이다', async () => {
      const clock = fakeClock(T0);
      const { store, inspect } = await setup({ now: clock.now });

      await store.put({ key: 'weather:a', value: { ok: true }, expiresAt: iso(T0 + 10 * MINUTE) });
      clock.set(T0 + 11 * MINUTE);

      expect(await inspect.isStored('weather:a')).toBe(true);
      await expect(store.get('weather:a')).resolves.toBeNull();
    });

    test('만료 항목은 TTL 삭제와 관계없이 miss: 만료 시각과 같은 순간부터 null이다', async () => {
      const clock = fakeClock(T0);
      const { store } = await setup({ now: clock.now });

      await store.put({ key: 'weather:a', value: { ok: true }, expiresAt: iso(T0 + 10 * MINUTE) });
      clock.set(T0 + 10 * MINUTE);

      await expect(store.get('weather:a')).resolves.toBeNull();
    });

    test('같은 키에 다시 put하면 값과 만료 시각을 바꾼다', async () => {
      const clock = fakeClock(T0);
      const { store } = await setup({ now: clock.now });

      await store.put({ key: 'weather:a', value: { v: 1 }, expiresAt: iso(T0 + 1 * MINUTE) });
      await store.put({ key: 'weather:a', value: { v: 2 }, expiresAt: iso(T0 + 30 * MINUTE) });
      clock.set(T0 + 5 * MINUTE);

      await expect(store.get('weather:a')).resolves.toEqual({ v: 2 });
    });

    test('키마다 따로 저장한다', async () => {
      const clock = fakeClock(T0);
      const { store } = await setup({ now: clock.now });

      await store.put({ key: 'weather:a', value: { v: 'a' }, expiresAt: iso(T0 + MINUTE) });
      await store.put({ key: 'weather:b', value: { v: 'b' }, expiresAt: iso(T0 + MINUTE) });

      await expect(store.get('weather:a')).resolves.toEqual({ v: 'a' });
      await expect(store.get('weather:b')).resolves.toEqual({ v: 'b' });
    });

    test.each([
      ['날짜가 아닌 문자열', 'not-a-date'],
      ['빈 문자열', ''],
      ['숫자(epoch)', T0 + MINUTE],
      ['null', null],
      ['UTC가 아닌 ISO', '2026-12-01T18:00:00+09:00'],
    ])(
      '만료 시각을 검증: %s는 ValidationError로 거부하고 저장하지 않는다',
      async (_label, expiresAt) => {
        const clock = fakeClock(T0);
        const { store, inspect } = await setup({ now: clock.now });

        await expect(
          store.put({ key: 'weather:a', value: { v: 1 }, expiresAt }),
        ).rejects.toMatchObject({ name: 'ValidationError' });
        expect(await inspect.isStored('weather:a')).toBe(false);
      },
    );

    test('빈 키는 ValidationError', async () => {
      const { store } = await setup({ now: fakeClock(T0).now });
      await expect(store.get('')).rejects.toMatchObject({ name: 'ValidationError' });
    });

    describe('allowStale (#64, D16)', () => {
      test('만료 전에는 { value, expiresAt, stale: false }', async () => {
        const clock = fakeClock(T0);
        const { store } = await setup({ now: clock.now });
        const expiresAt = iso(T0 + 10 * MINUTE);
        await store.put({ key: 'weather:a', value: { v: 1 }, expiresAt });
        clock.set(T0 + 9 * MINUTE);
        await expect(store.get('weather:a', { allowStale: true })).resolves.toEqual({
          value: { v: 1 },
          expiresAt,
          stale: false,
        });
      });

      test.each([0, DAY - 1000])('만료 후 %i ms에는 stale: true로 준다', async (delta) => {
        const clock = fakeClock(T0);
        const { store } = await setup({ now: clock.now });
        const expiresAt = iso(T0 + 10 * MINUTE);
        await store.put({ key: 'weather:a', value: { v: 1 }, expiresAt });
        clock.set(T0 + 10 * MINUTE + delta);
        await expect(store.get('weather:a')).resolves.toBeNull();
        await expect(store.get('weather:a', { allowStale: true })).resolves.toEqual({
          value: { v: 1 },
          expiresAt,
          stale: true,
        });
      });

      test.each([0, 1000])('보존 종료 후 %i ms에 저장소에 남아 있어도 null', async (delta) => {
        const clock = fakeClock(T0);
        const { store, inspect } = await setup({ now: clock.now });
        await store.put({ key: 'weather:a', value: { v: 1 }, expiresAt: iso(T0 + 10 * MINUTE) });
        clock.set(T0 + 10 * MINUTE + DAY + delta);
        expect(await inspect.isStored('weather:a')).toBe(true);
        await expect(store.get('weather:a', { allowStale: true })).resolves.toBeNull();
      });

      test('없는 키는 null', async () => {
        const { store } = await setup({ now: fakeClock(T0).now });
        await expect(store.get('weather:none', { allowStale: true })).resolves.toBeNull();
      });
    });

    testForDynamo(adapter)(`${DYNAMO_ONLY} TTL은 만료 시각에 하루를 더한 epoch 초다`, async () => {
      const clock = fakeClock(T0);
      const { store, inspect } = await setup({ now: clock.now });
      const expiresAt = iso(T0 + 10 * MINUTE + 500);

      await store.put({ key: 'weather:a', value: { v: 1 }, expiresAt });

      const ttl = await inspect.ttlEpochSeconds('weather:a');
      expect(Number.isInteger(ttl)).toBe(true);
      expect(ttl).toBe(Math.floor((Date.parse(expiresAt) + DAY) / 1000));
    });
  });
}

module.exports = { describeSafetyCacheContract };
