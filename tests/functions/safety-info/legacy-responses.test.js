/**
 * #62 (D14): 외부 정보 API 4개 Route의 응답이 리팩터링 전후로 같은지 확인한다(CON-2).
 *
 * - 스냅샷은 리팩터링 전 코드(master bf25f66)에서 먼저 만들었다.
 *   Provider 포트와 어댑터로 옮긴 뒤 응답 본문, 상태 코드, 외부 요청 파라미터가 바뀌면 실패해야 한다.
 * - axios만 jest.mock으로 바꿔 끼운다. 실제 외부 API와 AWS에는 접근하지 않는다.
 * - 오류 본문의 timestamp는 실행 시각이라 비교에서 뺀다.
 * - #63: 일시 오류(5xx, 네트워크 오류)는 한 번 재시도하므로 외부 요청(calls)이 두 번 기록된다.
 *   응답 본문과 상태 코드는 그대로다. 캐시는 끄고(SAFETY_CACHE_TABLE_NAME 없음),
 *   Circuit Breaker는 테스트마다 닫힌 상태로 되돌린다.
 * - #64 (D16): 기존 필드는 그대로 두고 출처별 상태만 더한다. 객체 본문에는 sources, 모든 응답에는
 *   X-Source-Status 헤더(스냅샷의 sourceStatus). 외부 정보를 얻지 못한 실패는 503이고 본문의 오류 코드는 그대로다.
 *   의료시설 resultCode 오류는 빈 목록 대신 503이다(빈 목록은 "근처 병원 없음"으로 오해될 수 있다).
 */
jest.mock('axios');
const axios = require('axios');

const { handler: integratedHandler } = require('../../../services/safety-info/handler');
const { handler: weatherHandler } = require('../../../src/functions/weather');
const { handler: medicalHandler } = require('../../../src/functions/medical');
const { resetCircuitBreakers } = require('../../../services/safety-info/providers');
const f = require('../../fixtures/safetyInfo');

// KST 2026-12-10 21:30 → 45분 전이므로 기상청 base_time은 2000
const NOW = new Date('2026-12-10T12:30:00Z');

const networkError = (message = 'socket hang up') =>
  Object.assign(new Error(message), { code: 'ECONNRESET' });

const httpError = (status, data) =>
  Object.assign(new Error(`Request failed with status code ${status}`), {
    response: { status, data },
  });

/** URL별 응답을 정한다. 값이 Error면 reject한다. */
const routeAxios = (routes) => {
  axios.get.mockImplementation(async (url) => {
    if (!(url in routes)) throw new Error(`unexpected url ${url}`);
    const r = routes[url];
    if (r instanceof Error) throw r;
    return { status: 200, data: r };
  });
};

const kmaOk = {
  [f.KMA_GRID_URL]: f.kmaGridText,
  [f.KMA_FCST_URL]: f.kmaFcstOk,
};

const invoke = async (handler, routeKey, query) => {
  const res = await handler({
    routeKey,
    queryStringParameters: query,
  });
  const body = JSON.parse(res.body);
  if (body && body.timestamp) body.timestamp = '<timestamp>';
  const calls = axios.get.mock.calls
    .map(([url, config]) => ({ url, params: config && config.params }))
    .sort((a, b) => a.url.localeCompare(b.url));
  const sourceStatus = res.headers && res.headers['X-Source-Status'];
  return { statusCode: res.statusCode, ...(sourceStatus && { sourceStatus }), body, calls };
};

const Q = { lon: '127.077', lat: '37.541' };

beforeAll(() => {
  // 시각만 고정한다. 재시도 대기(약 200 ms)와 기한 타이머는 실제 타이머로 돈다.
  jest.useFakeTimers({
    now: NOW,
    doNotFake: ['setTimeout', 'clearTimeout', 'setImmediate', 'nextTick', 'queueMicrotask'],
  });
});

afterAll(() => {
  jest.useRealTimers();
});

beforeEach(() => {
  axios.get.mockReset();
  resetCircuitBreakers();
  delete process.env.SAFETY_CACHE_TABLE_NAME;
  process.env.KMA_API_KEY = 'test-kma-key';
  process.env.NMC_HOSPITAL_KEY = 'test-nmc-key';
  process.env.NMC_HOSPITAL_ENDPOINT = f.NMC_ENDPOINT;
});

describe('GET /weather (통합)', () => {
  test('날씨·대기질 모두 성공', async () => {
    routeAxios({ ...kmaOk, [f.OPEN_METEO_URL]: f.openMeteoOk });
    expect(await invoke(integratedHandler, 'GET /weather', Q)).toMatchSnapshot();
  });

  test('날씨 실패(resultCode 03), 대기질 성공 → 200, weather null, unavailable', async () => {
    routeAxios({
      [f.KMA_GRID_URL]: f.kmaGridText,
      [f.KMA_FCST_URL]: f.kmaFcstNoData,
      [f.OPEN_METEO_URL]: f.openMeteoOk,
    });
    expect(await invoke(integratedHandler, 'GET /weather', Q)).toMatchSnapshot();
  });

  test('날씨 성공, 대기질 hourly 없음 → airQuality null, unavailable', async () => {
    routeAxios({ ...kmaOk, [f.OPEN_METEO_URL]: f.openMeteoNoHourly });
    expect(await invoke(integratedHandler, 'GET /weather', Q)).toMatchSnapshot();
  });

  test('대기질 등급별 메시지 (등급 4)', async () => {
    const hourly = { ...f.openMeteoOk.hourly, european_aqi: [4] };
    routeAxios({ ...kmaOk, [f.OPEN_METEO_URL]: { hourly } });
    const { body } = await invoke(integratedHandler, 'GET /weather', Q);
    expect(body.airQuality).toMatchSnapshot();
  });

  test('둘 다 실패 → 503 WEATHER_API_ERROR', async () => {
    routeAxios({
      [f.KMA_GRID_URL]: networkError(),
      [f.OPEN_METEO_URL]: httpError(503, { reason: 'busy' }),
    });
    expect(await invoke(integratedHandler, 'GET /weather', Q)).toMatchSnapshot();
  });

  test('lat 누락 → 400', async () => {
    expect(await invoke(integratedHandler, 'GET /weather', { lon: '127.077' })).toMatchSnapshot();
  });
});

describe('GET /weather/summary', () => {
  test('성공: 시각별로 묶은 예보 배열', async () => {
    routeAxios(kmaOk);
    expect(await invoke(weatherHandler, 'GET /weather/summary', Q)).toMatchSnapshot();
  });

  test('격자 변환 네트워크 오류 → 503 KMA_API_ERROR', async () => {
    routeAxios({ [f.KMA_GRID_URL]: networkError('timeout of 0ms') });
    expect(await invoke(weatherHandler, 'GET /weather/summary', Q)).toMatchSnapshot();
  });

  test('격자 변환 응답 형식 오류 → 503 KMA_API_ERROR', async () => {
    routeAxios({ [f.KMA_GRID_URL]: '#START7777\n' });
    expect(await invoke(weatherHandler, 'GET /weather/summary', Q)).toMatchSnapshot();
  });

  test('예보 resultCode 03 → 503 WEATHER_API_ERROR', async () => {
    routeAxios({
      [f.KMA_GRID_URL]: f.kmaGridText,
      [f.KMA_FCST_URL]: f.kmaFcstNoData,
    });
    expect(await invoke(weatherHandler, 'GET /weather/summary', Q)).toMatchSnapshot();
  });

  test('예보 응답 header 없음 → 503 WEATHER_API_ERROR', async () => {
    routeAxios({ [f.KMA_GRID_URL]: f.kmaGridText, [f.KMA_FCST_URL]: {} });
    expect(await invoke(weatherHandler, 'GET /weather/summary', Q)).toMatchSnapshot();
  });

  test('예보 HTTP 오류 → 503 WEATHER_API_ERROR', async () => {
    routeAxios({
      [f.KMA_GRID_URL]: f.kmaGridText,
      [f.KMA_FCST_URL]: httpError(502, 'Bad Gateway'),
    });
    expect(await invoke(weatherHandler, 'GET /weather/summary', Q)).toMatchSnapshot();
  });

  test('45분 이후에는 같은 시각을 base_time으로 쓴다', async () => {
    jest.setSystemTime(new Date('2026-12-10T12:50:00Z'));
    routeAxios(kmaOk);
    const { calls } = await invoke(weatherHandler, 'GET /weather/summary', Q);
    jest.setSystemTime(NOW);
    expect(calls).toMatchSnapshot();
  });
});

describe('GET /weather/airquality', () => {
  test('성공: 단위 변환된 대기질', async () => {
    routeAxios({ [f.OPEN_METEO_URL]: f.openMeteoOk });
    expect(await invoke(weatherHandler, 'GET /weather/airquality', Q)).toMatchSnapshot();
  });

  test('hourly 없음 → 404 AIRKOREA_API_ERROR', async () => {
    routeAxios({ [f.OPEN_METEO_URL]: f.openMeteoNoHourly });
    expect(await invoke(weatherHandler, 'GET /weather/airquality', Q)).toMatchSnapshot();
  });

  test('time 빈 배열 → 404', async () => {
    routeAxios({ [f.OPEN_METEO_URL]: { hourly: { time: [] } } });
    expect(await invoke(weatherHandler, 'GET /weather/airquality', Q)).toMatchSnapshot();
  });

  test('HTTP 429 → 503 AIRKOREA_API_ERROR', async () => {
    routeAxios({
      [f.OPEN_METEO_URL]: httpError(429, { reason: 'Too many requests' }),
    });
    expect(await invoke(weatherHandler, 'GET /weather/airquality', Q)).toMatchSnapshot();
  });

  test('네트워크 오류 → 503 AIRKOREA_API_ERROR', async () => {
    routeAxios({ [f.OPEN_METEO_URL]: networkError() });
    expect(await invoke(weatherHandler, 'GET /weather/airquality', Q)).toMatchSnapshot();
  });
});

describe('Weather 핸들러 기타', () => {
  test('없는 Route → 404', async () => {
    expect(await invoke(weatherHandler, 'GET /weather/x', Q)).toMatchSnapshot();
  });
});

describe('GET /medical/search', () => {
  const S = { Q0: '서울특별시', Q1: '광진구', QD: 'D001' };

  test('성공: 목록 그대로 반환, 기본 pageNo·numOfRows', async () => {
    routeAxios({ [f.NMC_URL]: f.nmcResponse([f.nmcItem(1), f.nmcItem(2)]) });
    expect(await invoke(medicalHandler, 'GET /medical/search', S)).toMatchSnapshot();
  });

  test('모든 문서화 파라미터 전달', async () => {
    routeAxios({ [f.NMC_URL]: f.nmcResponse([f.nmcItem(1)]) });
    const all = {
      Q0: '서울특별시',
      Q1: '광진구',
      QZ: 'B',
      QD: 'D001',
      QT: '1',
      QN: '테스트',
      ORD: 'NAME',
      pageNo: '2',
      numOfRows: '5',
    };
    const { calls } = await invoke(medicalHandler, 'GET /medical/search', all);
    expect(calls).toMatchSnapshot();
  });

  test('결과 1건(객체) → 배열', async () => {
    routeAxios({ [f.NMC_URL]: f.nmcResponse(f.nmcItem(1)) });
    expect(await invoke(medicalHandler, 'GET /medical/search', S)).toMatchSnapshot();
  });

  test('결과 없음 → 빈 배열', async () => {
    routeAxios({ [f.NMC_URL]: f.nmcResponse(undefined) });
    expect(await invoke(medicalHandler, 'GET /medical/search', S)).toMatchSnapshot();
  });

  test('resultCode 오류 → 503 UNEXPECTED_ERROR (빈 배열 아님)', async () => {
    routeAxios({ [f.NMC_URL]: f.nmcResponse(undefined, '30') });
    expect(await invoke(medicalHandler, 'GET /medical/search', S)).toMatchSnapshot();
  });

  test('HTTP 오류 → 503 UNEXPECTED_ERROR', async () => {
    routeAxios({ [f.NMC_URL]: httpError(500, 'err') });
    expect(await invoke(medicalHandler, 'GET /medical/search', S)).toMatchSnapshot();
  });

  test('환경 변수 없음 → 500 UNEXPECTED_ERROR', async () => {
    delete process.env.NMC_HOSPITAL_KEY;
    expect(await invoke(medicalHandler, 'GET /medical/search', S)).toMatchSnapshot();
  });

  test('검색 조건 없음 → 400', async () => {
    expect(await invoke(medicalHandler, 'GET /medical/search', {})).toMatchSnapshot();
  });

  test('없는 Route → 404', async () => {
    expect(await invoke(medicalHandler, 'GET /medical/x', S)).toMatchSnapshot();
  });
});
