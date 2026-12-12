/**
 * #63: SafetyCache 계약 (PORT_CONTRACTS.md 1절). 메모리 구현과 DynamoDB 구현에 같은 계약을 돌린다.
 * DynamoDB는 aws-sdk-client-mock으로 바꿔 끼우고, 항목은 테스트 안의 Map에 둔다(AWS 접근 없음).
 * TTL 삭제 전 상태(만료됐지만 남은 항목)를 흉내 내려고 Map에서 항목을 지우지 않는다.
 *
 * 계약 항목은 PR #79(tests/contracts/safetyCache.contract.js)와 같다. #79 병합 뒤 그 하네스에 이 구현들을 등록한다.
 * #64 (D16, P4 2.1): get(key, { allowStale: true })와 보존 기간(expiresAt + 1일)을 더했다.
 * 그래서 DynamoDB TTL 속성은 expiresAt이 아니라 expiresAt + 1일이다. #79의 TTL 검사도 이에 맞춰야 한다.
 */
const { mockClient } = require('aws-sdk-client-mock');
const { DynamoDBDocumentClient, GetCommand, PutCommand } = require('@aws-sdk/lib-dynamodb');
const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
const {
  InMemorySafetyCache,
} = require('../../../services/safety-info/adapters/memory/InMemorySafetyCache');
const {
  DynamoSafetyCache,
} = require('../../../services/safety-info/adapters/dynamo/DynamoSafetyCache');

const T0 = Date.parse('2026-12-01T09:00:00.000Z');
const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;
const iso = (ms) => new Date(ms).toISOString();
const TABLE = 'ku-swt-test-SAFETY_CACHE';

const fakeClock = (start) => {
  let current = start;
  return { now: () => current, set: (ms) => (current = ms) };
};

const ddbMock = mockClient(DynamoDBDocumentClient);

const HARNESSES = {
  memory: ({ now }) => {
    const store = new InMemorySafetyCache({ now });
    return { store, isStored: (key) => store.isStored(key) };
  },
  dynamo: ({ now }) => {
    const items = new Map();
    ddbMock.reset();
    ddbMock.on(GetCommand).callsFake(({ TableName, Key }) => {
      expect(TableName).toBe(TABLE);
      const item = items.get(Key.cache_key);
      return item ? { Item: structuredClone(item) } : {};
    });
    ddbMock.on(PutCommand).callsFake(({ TableName, Item }) => {
      expect(TableName).toBe(TABLE);
      items.set(Item.cache_key, structuredClone(Item));
      return {};
    });
    const client = DynamoDBDocumentClient.from(new DynamoDBClient({ region: 'ap-northeast-2' }));
    const store = new DynamoSafetyCache({ client, tableName: TABLE, now });
    return {
      store,
      isStored: (key) => items.has(key),
      ttlEpochSeconds: (key) => items.get(key).ttl,
    };
  },
};

describe.each(Object.keys(HARNESSES))('SafetyCache 계약: %s', (kind) => {
  const setup = (clock) => HARNESSES[kind]({ now: clock.now });

  test('없는 키는 null', async () => {
    const { store } = setup(fakeClock(T0));
    await expect(store.get('weather:a')).resolves.toBeNull();
  });

  test('만료 전에는 저장한 값을 그대로 준다', async () => {
    const clock = fakeClock(T0);
    const { store } = setup(clock);
    const value = [{ time: '2100', temperature: '0' }, { time: '2200' }];
    await store.put({ key: 'weather:a', value, expiresAt: iso(T0 + 10 * MINUTE) });
    clock.set(T0 + 9 * MINUTE);
    await expect(store.get('weather:a')).resolves.toEqual(value);
  });

  test('만료 시각이 지나면 저장소에 남아 있어도 null', async () => {
    const clock = fakeClock(T0);
    const { store, isStored } = setup(clock);
    await store.put({ key: 'weather:a', value: { ok: true }, expiresAt: iso(T0 + 10 * MINUTE) });
    clock.set(T0 + 11 * MINUTE);
    expect(isStored('weather:a')).toBe(true);
    await expect(store.get('weather:a')).resolves.toBeNull();
  });

  test('만료 시각과 같은 순간부터 null', async () => {
    const clock = fakeClock(T0);
    const { store } = setup(clock);
    await store.put({ key: 'weather:a', value: { ok: true }, expiresAt: iso(T0 + 10 * MINUTE) });
    clock.set(T0 + 10 * MINUTE);
    await expect(store.get('weather:a')).resolves.toBeNull();
  });

  test('같은 키에 다시 put하면 값과 만료 시각을 바꾼다', async () => {
    const clock = fakeClock(T0);
    const { store } = setup(clock);
    await store.put({ key: 'weather:a', value: { v: 1 }, expiresAt: iso(T0 + MINUTE) });
    await store.put({ key: 'weather:a', value: { v: 2 }, expiresAt: iso(T0 + 30 * MINUTE) });
    clock.set(T0 + 5 * MINUTE);
    await expect(store.get('weather:a')).resolves.toEqual({ v: 2 });
  });

  test('키마다 따로 저장한다', async () => {
    const { store } = setup(fakeClock(T0));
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
  ])('만료 시각 검증: %s는 ValidationError, 저장하지 않는다', async (_, expiresAt) => {
    const { store, isStored } = setup(fakeClock(T0));
    await expect(store.put({ key: 'weather:a', value: { v: 1 }, expiresAt })).rejects.toMatchObject(
      {
        name: 'ValidationError',
      },
    );
    expect(isStored('weather:a')).toBe(false);
  });

  test('빈 키는 ValidationError', async () => {
    const { store } = setup(fakeClock(T0));
    await expect(store.get('')).rejects.toMatchObject({ name: 'ValidationError' });
  });

  describe('allowStale (#64, D16)', () => {
    test('만료 전에는 { value, expiresAt, stale: false }', async () => {
      const clock = fakeClock(T0);
      const { store } = setup(clock);
      const expiresAt = iso(T0 + 10 * MINUTE);
      await store.put({ key: 'weather:a', value: { v: 1 }, expiresAt });
      clock.set(T0 + 9 * MINUTE);
      await expect(store.get('weather:a', { allowStale: true })).resolves.toEqual({
        value: { v: 1 },
        expiresAt,
        stale: false,
      });
    });

    test('만료 뒤에도 보존 기간(1일) 안이면 stale: true로 준다', async () => {
      const clock = fakeClock(T0);
      const { store } = setup(clock);
      const expiresAt = iso(T0 + 10 * MINUTE);
      await store.put({ key: 'weather:a', value: { v: 1 }, expiresAt });
      clock.set(T0 + 10 * MINUTE + DAY - 1000);
      await expect(store.get('weather:a')).resolves.toBeNull();
      await expect(store.get('weather:a', { allowStale: true })).resolves.toEqual({
        value: { v: 1 },
        expiresAt,
        stale: true,
      });
    });

    test('보존 기간이 지나면 저장소에 남아 있어도 null', async () => {
      const clock = fakeClock(T0);
      const { store, isStored } = setup(clock);
      await store.put({ key: 'weather:a', value: { v: 1 }, expiresAt: iso(T0 + 10 * MINUTE) });
      clock.set(T0 + 10 * MINUTE + DAY);
      expect(isStored('weather:a')).toBe(true);
      await expect(store.get('weather:a', { allowStale: true })).resolves.toBeNull();
    });

    test('없는 키는 null', async () => {
      const { store } = setup(fakeClock(T0));
      await expect(store.get('weather:none', { allowStale: true })).resolves.toBeNull();
    });
  });

  if (kind === 'dynamo') {
    test('[DynamoDB] TTL 속성은 epoch 초(정수)이고 expiresAt + 1일이다 (P4 2.1)', async () => {
      const harness = setup(fakeClock(T0));
      const expiresAt = iso(T0 + 10 * MINUTE + 500);
      await harness.store.put({ key: 'weather:a', value: { v: 1 }, expiresAt });
      const ttl = harness.ttlEpochSeconds('weather:a');
      expect(Number.isInteger(ttl)).toBe(true);
      expect(Math.abs(ttl * 1000 - (Date.parse(expiresAt) + DAY))).toBeLessThan(1000);
    });
  }
});
