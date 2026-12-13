/**
 * #63: 핸들러(Composition Root)가 SAFETY_CACHE_TABLE_NAME이 있을 때 DynamoSafetyCache를 조립하는지 확인한다.
 * #64 (D16): 외부가 실패하면 stale 캐시로 200 + 출처 상태 stale, stale도 없으면 503.
 * axios는 jest.mock, DynamoDB는 aws-sdk-client-mock으로 바꾼다. 외부 API와 AWS에는 접근하지 않는다.
 */
jest.mock('axios');
const axios = require('axios');
const { mockClient } = require('aws-sdk-client-mock');
const { DynamoDBDocumentClient, GetCommand, PutCommand } = require('@aws-sdk/lib-dynamodb');

// #52(D1): 4개 Route 모두 SafetyInfo 도메인 Lambda가 처리한다.
const { handler: safetyInfoHandler } = require('../../../services/safety-info/handler');
const { resetCircuitBreakers } = require('../../../services/safety-info/providers');
const f = require('../../fixtures/safetyInfo');

const TABLE = 'ku-swt-test-SAFETY_CACHE';
const NOW = new Date('2026-12-10T12:30:00Z');
const Q = { lon: '127.077', lat: '37.541' };

const ddbMock = mockClient(DynamoDBDocumentClient);
let items;

const routeAxios = (routes) =>
  axios.get.mockImplementation(async (url) => {
    const r = routes[url];
    if (r instanceof Error) throw r;
    return { status: 200, data: r };
  });

const invoke = async (handler, routeKey, query) => {
  const res = await handler({ routeKey, queryStringParameters: query });
  return {
    statusCode: res.statusCode,
    sourceStatus: res.headers['X-Source-Status'],
    body: JSON.parse(res.body),
  };
};

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

beforeAll(() => {
  jest.useFakeTimers({
    now: NOW,
    doNotFake: ['setTimeout', 'clearTimeout', 'setImmediate', 'nextTick', 'queueMicrotask'],
  });
});

afterAll(() => {
  jest.useRealTimers();
  ddbMock.restore();
});

beforeEach(() => {
  axios.get.mockReset();
  resetCircuitBreakers();
  items = new Map();
  ddbMock.reset();
  ddbMock.on(GetCommand).callsFake(({ Key }) => {
    const item = items.get(Key.cache_key);
    return item ? { Item: structuredClone(item) } : {};
  });
  ddbMock.on(PutCommand).callsFake(({ Item }) => {
    items.set(Item.cache_key, structuredClone(Item));
    return {};
  });
  process.env.KMA_API_KEY = 'test-kma-key';
  process.env.NMC_HOSPITAL_KEY = 'test-nmc-key';
  process.env.NMC_HOSPITAL_ENDPOINT = f.NMC_ENDPOINT;
  process.env.SAFETY_CACHE_TABLE_NAME = TABLE;
});

afterEach(() => {
  delete process.env.SAFETY_CACHE_TABLE_NAME;
});

test('GET /weather: 두 번째 요청은 외부 호출 없이 같은 응답', async () => {
  routeAxios({
    [f.KMA_GRID_URL]: f.kmaGridText,
    [f.KMA_FCST_URL]: f.kmaFcstOk,
    [f.OPEN_METEO_URL]: f.openMeteoOk,
  });

  const first = await invoke(safetyInfoHandler, 'GET /weather', Q);
  expect(axios.get).toHaveBeenCalledTimes(3);
  const second = await invoke(safetyInfoHandler, 'GET /weather', Q);

  expect(axios.get).toHaveBeenCalledTimes(3);
  expect(second).toEqual(first);
  expect(first.statusCode).toBe(200);
  const puts = ddbMock.commandCalls(PutCommand).map((c) => c.args[0].input);
  expect(puts.map((p) => p.TableName)).toEqual([TABLE, TABLE, TABLE, TABLE]);
  // 시각 칸 키와 stale 키(위치만)를 함께 저장한다 (#64)
  expect(puts.map((p) => p.Item.cache_key).sort()).toEqual([
    'airquality:v1:37.54:127.08:2026-12-10T21',
    'airquality:v1:37.54:127.08:latest',
    'weather:v1:37.54:127.08:202612102000',
    'weather:v1:37.54:127.08:latest',
  ]);
  // 만료 1시간, 실제 삭제(TTL)는 그 뒤 1일 (P4 2.1)
  for (const p of puts) {
    expect(p.Item.expires_at).toBe(new Date(NOW.getTime() + HOUR_MS).toISOString());
    expect(p.Item.ttl).toBe((NOW.getTime() + HOUR_MS + DAY_MS) / 1000);
  }
});

test('GET /weather/summary와 GET /weather가 같은 날씨 캐시를 쓴다', async () => {
  routeAxios({
    [f.KMA_GRID_URL]: f.kmaGridText,
    [f.KMA_FCST_URL]: f.kmaFcstOk,
    [f.OPEN_METEO_URL]: f.openMeteoOk,
  });
  const summary = await invoke(safetyInfoHandler, 'GET /weather/summary', Q);
  axios.get.mockClear();
  await invoke(safetyInfoHandler, 'GET /weather', Q);
  expect(axios.get.mock.calls.map(([url]) => url)).toEqual([f.OPEN_METEO_URL]);
  expect(summary.body[0].fcstTime).toBe('2100');
});

test('GET /medical/search: 같은 조건은 캐시, 응답 형식은 그대로', async () => {
  routeAxios({ [f.NMC_URL]: f.nmcResponse([f.nmcItem(1)]) });
  const S = { Q0: '서울특별시', Q1: '광진구' };
  const first = await invoke(safetyInfoHandler, 'GET /medical/search', S);
  const second = await invoke(safetyInfoHandler, 'GET /medical/search', {
    Q1: '광진구',
    Q0: '서울특별시',
  });
  expect(axios.get).toHaveBeenCalledTimes(1);
  expect(second).toEqual(first);
  expect(first.body[0]).toEqual(f.nmcItem(1));
});

test('캐시 테이블 접근이 실패해도 외부에서 답한다 (fail-open)', async () => {
  ddbMock.on(GetCommand).rejects(new Error('AccessDeniedException'));
  ddbMock.on(PutCommand).rejects(new Error('AccessDeniedException'));
  routeAxios({ [f.OPEN_METEO_URL]: f.openMeteoOk });
  const res = await invoke(safetyInfoHandler, 'GET /weather/airquality', Q);
  expect(res.statusCode).toBe(200);
  expect(res.body.pm10Value).toBe(31.4);
});

test('SAFETY_CACHE_TABLE_NAME이 없으면(production) DynamoDB를 부르지 않는다', async () => {
  delete process.env.SAFETY_CACHE_TABLE_NAME;
  routeAxios({ [f.OPEN_METEO_URL]: f.openMeteoOk });
  await invoke(safetyInfoHandler, 'GET /weather/airquality', Q);
  await invoke(safetyInfoHandler, 'GET /weather/airquality', Q);
  expect(ddbMock.calls()).toHaveLength(0);
  expect(axios.get).toHaveBeenCalledTimes(2);
});

describe('부분 응답 (#64, D16)', () => {
  const okRoutes = {
    [f.KMA_GRID_URL]: f.kmaGridText,
    [f.KMA_FCST_URL]: f.kmaFcstOk,
    [f.OPEN_METEO_URL]: f.openMeteoOk,
  };
  const downRoutes = {
    [f.KMA_GRID_URL]: new Error('KMA down'),
    [f.KMA_FCST_URL]: new Error('KMA down'),
    [f.OPEN_METEO_URL]: new Error('Open-Meteo down'),
  };

  afterEach(() => {
    jest.setSystemTime(NOW);
  });

  test('GET /weather: 정상이면 sources와 헤더가 모두 ok', async () => {
    routeAxios(okRoutes);
    const res = await invoke(safetyInfoHandler, 'GET /weather', Q);
    expect(res.statusCode).toBe(200);
    expect(res.body.sources).toEqual({ weather: 'ok', airQuality: 'ok' });
    expect(res.sourceStatus).toBe('weather=ok, airQuality=ok');
  });

  test('GET /weather: 다음 시각에 외부가 모두 실패하면 지난 시각의 캐시를 stale로 준다', async () => {
    routeAxios(okRoutes);
    const fresh = await invoke(safetyInfoHandler, 'GET /weather', Q);

    // 2시간 뒤: 시각 칸 키는 달라지고 캐시도 만료됐다. 외부는 모두 실패한다.
    jest.setSystemTime(NOW.getTime() + 2 * HOUR_MS);
    routeAxios(downRoutes);
    const res = await invoke(safetyInfoHandler, 'GET /weather', Q);

    expect(res.statusCode).toBe(200);
    expect(res.body.weather).toEqual(fresh.body.weather);
    expect(res.body.airQuality).toEqual(fresh.body.airQuality);
    expect(res.body.sources).toEqual({ weather: 'stale', airQuality: 'stale' });
    expect(res.sourceStatus).toBe('weather=stale, airQuality=stale');
  });

  test('GET /weather: 한쪽만 stale도 없이 실패하면 그쪽만 null + unavailable', async () => {
    routeAxios({ ...okRoutes, [f.OPEN_METEO_URL]: new Error('Open-Meteo down') });
    const res = await invoke(safetyInfoHandler, 'GET /weather', Q);
    expect(res.statusCode).toBe(200);
    expect(res.body.airQuality).toBeNull();
    expect(res.body.sources).toEqual({ weather: 'ok', airQuality: 'unavailable' });
  });

  test('GET /weather: 둘 다 실패하고 stale도 없으면 503 WEATHER_API_ERROR', async () => {
    routeAxios(downRoutes);
    const res = await invoke(safetyInfoHandler, 'GET /weather', Q);
    expect(res.statusCode).toBe(503);
    expect(res.body.error.code).toBe('WEATHER_API_ERROR');
    expect(res.sourceStatus).toBe('weather=unavailable, airQuality=unavailable');
  });

  test('GET /weather/summary: stale이면 200 + 본문 배열 그대로, 헤더로만 stale', async () => {
    routeAxios(okRoutes);
    const fresh = await invoke(safetyInfoHandler, 'GET /weather/summary', Q);
    jest.setSystemTime(NOW.getTime() + 2 * HOUR_MS);
    routeAxios(downRoutes);
    const res = await invoke(safetyInfoHandler, 'GET /weather/summary', Q);
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual(fresh.body);
    expect(Array.isArray(res.body)).toBe(true);
    expect(res.sourceStatus).toBe('weather=stale');
  });

  test('GET /weather/airquality: stale이면 200 + sources.airQuality stale, 없으면 503', async () => {
    routeAxios(downRoutes);
    const none = await invoke(safetyInfoHandler, 'GET /weather/airquality', Q);
    expect(none.statusCode).toBe(503);
    expect(none.body.error.code).toBe('AIRKOREA_API_ERROR');

    routeAxios(okRoutes);
    await invoke(safetyInfoHandler, 'GET /weather/airquality', Q);
    jest.setSystemTime(NOW.getTime() + 2 * HOUR_MS);
    routeAxios(downRoutes);
    const res = await invoke(safetyInfoHandler, 'GET /weather/airquality', Q);
    expect(res.statusCode).toBe(200);
    expect(res.body.pm10Value).toBe(31.4);
    expect(res.body.sources).toEqual({ airQuality: 'stale' });
    expect(res.sourceStatus).toBe('airQuality=stale');
  });

  test('GET /medical/search: 만료(1일) 뒤 외부가 실패하면 stale, 보존 기간도 지나면 503', async () => {
    const S = { Q0: '서울특별시', Q1: '광진구' };
    routeAxios({ [f.NMC_URL]: f.nmcResponse([f.nmcItem(1)]) });
    const fresh = await invoke(safetyInfoHandler, 'GET /medical/search', S);
    expect(fresh.sourceStatus).toBe('medical=ok');

    routeAxios({ [f.NMC_URL]: new Error('NMC down') });
    jest.setSystemTime(NOW.getTime() + DAY_MS + HOUR_MS);
    const stale = await invoke(safetyInfoHandler, 'GET /medical/search', S);
    expect(stale.statusCode).toBe(200);
    expect(stale.body).toEqual(fresh.body);
    expect(stale.sourceStatus).toBe('medical=stale');

    jest.setSystemTime(NOW.getTime() + 2 * DAY_MS);
    const gone = await invoke(safetyInfoHandler, 'GET /medical/search', S);
    expect(gone.statusCode).toBe(503);
    expect(gone.body.error.code).toBe('UNEXPECTED_ERROR');
    expect(gone.sourceStatus).toBe('medical=unavailable');
  });

  test('GET /medical/search: 외부 오류(resultCode)를 빈 목록으로 주지 않는다', async () => {
    routeAxios({ [f.NMC_URL]: f.nmcResponse(undefined, '30') });
    const res = await invoke(safetyInfoHandler, 'GET /medical/search', { Q0: '서울특별시' });
    expect(res.statusCode).toBe(503);
    expect(res.body).not.toEqual([]);
  });

  test('결과가 정말 없으면(resultCode 00, 항목 없음) 200 빈 목록', async () => {
    routeAxios({ [f.NMC_URL]: f.nmcResponse(undefined) });
    const res = await invoke(safetyInfoHandler, 'GET /medical/search', { Q0: '서울특별시' });
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual([]);
    expect(res.sourceStatus).toBe('medical=ok');
  });
});
