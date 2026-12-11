/**
 * #63: 핸들러(Composition Root)가 SAFETY_CACHE_TABLE_NAME이 있을 때 DynamoSafetyCache를 조립하는지 확인한다.
 * axios는 jest.mock, DynamoDB는 aws-sdk-client-mock으로 바꾼다. 외부 API와 AWS에는 접근하지 않는다.
 */
jest.mock('axios');
const axios = require('axios');
const { mockClient } = require('aws-sdk-client-mock');
const { DynamoDBDocumentClient, GetCommand, PutCommand } = require('@aws-sdk/lib-dynamodb');

const { handler: weatherHandler } = require('../../../src/functions/weather');
const { handler: medicalHandler } = require('../../../src/functions/medical');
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
  return { statusCode: res.statusCode, body: JSON.parse(res.body) };
};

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

  const first = await invoke(weatherHandler, 'GET /weather', Q);
  expect(axios.get).toHaveBeenCalledTimes(3);
  const second = await invoke(weatherHandler, 'GET /weather', Q);

  expect(axios.get).toHaveBeenCalledTimes(3);
  expect(second).toEqual(first);
  expect(first.statusCode).toBe(200);
  expect(ddbMock.commandCalls(PutCommand).map((c) => c.args[0].input.TableName)).toEqual([
    TABLE,
    TABLE,
  ]);
  const ttls = ddbMock.commandCalls(PutCommand).map((c) => c.args[0].input.Item.ttl);
  expect(ttls).toEqual([NOW.getTime() / 1000 + 3600, NOW.getTime() / 1000 + 3600]);
});

test('GET /weather/summary와 GET /weather가 같은 날씨 캐시를 쓴다', async () => {
  routeAxios({
    [f.KMA_GRID_URL]: f.kmaGridText,
    [f.KMA_FCST_URL]: f.kmaFcstOk,
    [f.OPEN_METEO_URL]: f.openMeteoOk,
  });
  const summary = await invoke(weatherHandler, 'GET /weather/summary', Q);
  axios.get.mockClear();
  await invoke(weatherHandler, 'GET /weather', Q);
  expect(axios.get.mock.calls.map(([url]) => url)).toEqual([f.OPEN_METEO_URL]);
  expect(summary.body[0].fcstTime).toBe('2100');
});

test('GET /medical/search: 같은 조건은 캐시, 응답 형식은 그대로', async () => {
  routeAxios({ [f.NMC_URL]: f.nmcResponse([f.nmcItem(1)]) });
  const S = { Q0: '서울특별시', Q1: '광진구' };
  const first = await invoke(medicalHandler, 'GET /medical/search', S);
  const second = await invoke(medicalHandler, 'GET /medical/search', {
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
  const res = await invoke(weatherHandler, 'GET /weather/airquality', Q);
  expect(res.statusCode).toBe(200);
  expect(res.body.pm10Value).toBe(31.4);
});

test('SAFETY_CACHE_TABLE_NAME이 없으면(production) DynamoDB를 부르지 않는다', async () => {
  delete process.env.SAFETY_CACHE_TABLE_NAME;
  routeAxios({ [f.OPEN_METEO_URL]: f.openMeteoOk });
  await invoke(weatherHandler, 'GET /weather/airquality', Q);
  await invoke(weatherHandler, 'GET /weather/airquality', Q);
  expect(ddbMock.calls()).toHaveLength(0);
  expect(axios.get).toHaveBeenCalledTimes(2);
});
