/**
 * #65 품질 시나리오 QR3.1 (Availability). 보고서 8.2, P4 2절, TO_BE D16·D17, #63·#64.
 *
 * 자극: 외부 시스템(기상청·Open-Meteo·NMC)이 10초 지연한다.
 * 응답 기준: 캐시나 나머지 정보로 부분 응답한다.
 * 측정 기준: 3초 이내 응답, 출처별 상태(ok/stale/unavailable) 포함.
 *
 * 조립: SafetyInfo handler를 그대로 쓰고 axios와 캐시 테이블(SAFETY_CACHE)만 바꾼다.
 * 기한·재시도 타이머와 시계(Date)는 **실제 시간**으로 돈다(각 테스트가 약 3초 걸린다).
 * 기한 계산이 Date.now를 쓰므로 시계를 멈추거나 느리게 흘리면 남은 기한이 줄지 않아 실제보다 늦게 잰다.
 * 캐시를 채우는 정상 호출만 fixture 날짜로 고정해 실행한다(atFixtureTime).
 * 지연 응답은 요청의 AbortSignal이 끊으면 바로 끝나고, 끊지 않아도 테스트 프로세스를 붙잡지 않는다.
 */
jest.mock('axios');
const axios = require('axios');
const { mockClient } = require('aws-sdk-client-mock');
const { DynamoDBDocumentClient, GetCommand, PutCommand } = require('@aws-sdk/lib-dynamodb');

const { handler } = require('../../services/safety-info/handler');
const { resetCircuitBreakers } = require('../../services/safety-info/providers');
const f = require('../fixtures/safetyInfo');

jest.setTimeout(20_000);

const NOW = new Date('2026-12-10T12:30:00Z');
const BUDGET_MS = 3000;
// 기한 3초 뒤 응답을 조립하는 시간. 이보다 늦으면 기한이 지켜지지 않은 것이다.
const MARGIN_MS = 500;
const DELAY_MS = 10_000;
const CACHE_TABLE = 'qr31-SAFETY_CACHE';

const ddbMock = mockClient(DynamoDBDocumentClient);
let cache;

/** 고정 시각(fixture의 예보 날짜)으로 함수를 실행한다. 타이머와 시계 측정은 진짜를 쓴다. */
const atFixtureTime = async (fn) => {
  jest.useFakeTimers({
    now: NOW,
    doNotFake: [
      'setTimeout',
      'clearTimeout',
      'setImmediate',
      'nextTick',
      'queueMicrotask',
      'performance',
      'hrtime',
    ],
  });
  try {
    return await fn();
  } finally {
    jest.useRealTimers();
  }
};
afterAll(() => ddbMock.restore());

beforeEach(() => {
  axios.get.mockReset();
  resetCircuitBreakers();
  cache = new Map();
  ddbMock.reset();
  ddbMock.on(GetCommand).callsFake(({ Key }) => {
    const item = cache.get(Key.cache_key);
    return item ? { Item: structuredClone(item) } : {};
  });
  ddbMock.on(PutCommand).callsFake(({ Item }) => {
    cache.set(Item.cache_key, structuredClone(Item));
    return {};
  });
  process.env.KMA_API_KEY = 'test-kma-key';
  process.env.NMC_HOSPITAL_KEY = 'test-nmc-key';
  process.env.NMC_HOSPITAL_ENDPOINT = f.NMC_ENDPOINT;
  process.env.SAFETY_CACHE_TABLE_NAME = CACHE_TABLE;
});
afterEach(() => {
  delete process.env.SAFETY_CACHE_TABLE_NAME;
});

const SLOW = Symbol('slow');

/** URL별 응답. SLOW면 10초 뒤에 응답한다(요청이 끊기면 그때 거부). */
const routeAxios = (routes) => {
  axios.get.mockImplementation((url, config = {}) => {
    if (!(url in routes)) return Promise.reject(new Error(`unexpected url ${url}`));
    const r = routes[url];
    if (r !== SLOW) return Promise.resolve({ status: 200, data: r });
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => resolve({ status: 200, data: null }), DELAY_MS);
      timer.unref?.();
      config.signal?.addEventListener('abort', () => {
        clearTimeout(timer);
        reject(Object.assign(new Error('canceled'), { code: 'ERR_CANCELED' }));
      });
    });
  });
};

const Q = { lon: '127.077', lat: '37.541' };
const MEDICAL_Q = { Q0: '서울특별시', Q1: '광진구' };

/** 요청 하나를 보내고 실제 경과 시간을 잰다. */
const timed = async (routeKey, query) => {
  const started = performance.now();
  const res = await handler({ routeKey, queryStringParameters: query });
  const elapsedMs = performance.now() - started;
  // QR_REPORT=1이면 측정값을 출력한다(docs/operations/QUALITY_SCENARIOS.md 기록용).
  if (process.env.QR_REPORT) {
    process.stdout.write(`QR3.1 ${routeKey} ${res.statusCode} ${elapsedMs.toFixed(0)}ms\n`);
  }
  return {
    elapsedMs,
    statusCode: res.statusCode,
    sourceStatus: res.headers?.['X-Source-Status'],
    body: JSON.parse(res.body),
  };
};

const expectWithinBudget = ({ elapsedMs }) => {
  // 시계가 가짜로 멈춰 있으면 0이 나와 검사가 무의미해진다. 기한까지 실제로 기다렸는지도 본다.
  expect(elapsedMs).toBeGreaterThan(BUDGET_MS - MARGIN_MS);
  expect(elapsedMs).toBeLessThan(BUDGET_MS + MARGIN_MS);
};

describe('QR3.1 외부 API 10초 지연 → 3초 이내 부분 응답', () => {
  test('GET /weather: 기상청만 10초 지연 → 3초 안에 200, 대기질은 ok, 날씨는 unavailable', async () => {
    routeAxios({ [f.KMA_FCST_URL]: SLOW, [f.OPEN_METEO_URL]: f.openMeteoOk });
    const res = await timed('GET /weather', Q);
    expectWithinBudget(res);
    expect(res.statusCode).toBe(200);
    expect(res.body.sources).toEqual({ weather: 'unavailable', airQuality: 'ok' });
    expect(res.sourceStatus).toContain('weather=unavailable');
  });

  test('GET /weather: 캐시가 만료된 뒤 기상청이 10초 지연 → 3초 안에 이전 값(stale)으로 응답', async () => {
    routeAxios({ [f.KMA_FCST_URL]: f.kmaFcstOk, [f.OPEN_METEO_URL]: f.openMeteoOk });
    const warm = await atFixtureTime(() => timed('GET /weather', Q));
    expect(warm.body.sources).toEqual({ weather: 'ok', airQuality: 'ok' });

    // 캐시 항목을 "1시간 전에 만료됨"으로 옮긴다(TTL은 지났고 stale 보존 기간 1일 안). 같은 위치를 다시 조회한다.
    const expiredAt = Date.now() - 60 * 60 * 1000;
    for (const item of cache.values()) {
      item.expires_at = new Date(expiredAt).toISOString();
      item.ttl = Math.floor((expiredAt + 24 * 60 * 60 * 1000) / 1000);
    }
    routeAxios({ [f.KMA_FCST_URL]: SLOW, [f.OPEN_METEO_URL]: SLOW });
    const res = await timed('GET /weather', Q);
    expectWithinBudget(res);
    expect(res.statusCode).toBe(200);
    expect(res.body.sources).toEqual({ weather: 'stale', airQuality: 'stale' });
  });

  test('GET /weather: 모든 외부 API가 10초 지연하고 캐시도 없으면 3초 안에 503과 출처 상태', async () => {
    routeAxios({ [f.KMA_FCST_URL]: SLOW, [f.OPEN_METEO_URL]: SLOW });
    const res = await timed('GET /weather', Q);
    expectWithinBudget(res);
    expect(res.statusCode).toBe(503);
    expect(res.sourceStatus).toContain('weather=unavailable');
    expect(res.sourceStatus).toContain('airQuality=unavailable');
  });

  test('GET /medical/search: NMC 10초 지연 → 3초 안에 503과 출처 상태(빈 목록으로 속이지 않는다)', async () => {
    routeAxios({ [f.NMC_URL]: SLOW });
    const res = await timed('GET /medical/search', MEDICAL_Q);
    expectWithinBudget(res);
    expect(res.statusCode).toBe(503);
    expect(res.sourceStatus).toContain('medical=unavailable');
  });
});
