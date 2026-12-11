/**
 * #62: Provider 포트 계약 테스트. 실제 어댑터(가짜 http 주입)와 메모리 구현에 같은 계약을 돌린다(LSP).
 *
 * 계약: 포트 메서드를 갖춘다 / 성공하면 내부 모델을 준다 /
 *       외부가 어떤 식으로 실패해도 ProviderUnavailable만 던진다.
 * 그리고 유스케이스는 어떤 구현을 조립해도 같은 코드로 동작한다(QR1.2).
 */
const { assertImplements } = require('../../../services/safety-info/ports');
const { ProviderUnavailable } = require('../../../services/safety-info/ports/ProviderUnavailable');
const { KmaAdapter } = require('../../../services/safety-info/adapters/kma/KmaAdapter');
const {
  OpenMeteoAdapter,
} = require('../../../services/safety-info/adapters/open-meteo/OpenMeteoAdapter');
const { NmcAdapter } = require('../../../services/safety-info/adapters/nmc/NmcAdapter');
const {
  FixedWeatherProvider,
  FixedAirQualityProvider,
  FixedMedicalFacilityProvider,
} = require('../../../services/safety-info/adapters/memory/FixedProviders');
const { createSafetyProviders } = require('../../../services/safety-info/providers');
const { makeGetIntegratedWeather } = require('../../../services/safety-info/application/weather');
const f = require('../../fixtures/safetyInfo');

const LOC = { lon: '127.077', lat: '37.541' };
const now = () => new Date('2026-12-10T12:30:00Z');

const httpReturning = (data) => ({ get: async () => ({ status: 200, data }) });
const httpThrowing = (err) => ({
  get: async () => {
    throw err;
  },
});
const httpByUrl = (routes) => ({
  get: async (url) => ({ status: 200, data: routes[url] }),
});

const FAILURES = {
  '네트워크 오류': () => httpThrowing(Object.assign(new Error('reset'), { code: 'ECONNRESET' })),
  'HTTP 503': () =>
    httpThrowing(Object.assign(new Error('503'), { response: { status: 503, data: {} } })),
  '빈 본문': () => httpReturning(undefined),
  '형식이 다른 본문': () => httpReturning(42),
};

const PROVIDERS = [
  {
    port: 'WeatherProvider',
    call: (p) => p.getForecast(LOC),
    ok: () =>
      new KmaAdapter({
        authKey: 'k',
        now,
        http: httpByUrl({ [f.KMA_GRID_URL]: f.kmaGridText, [f.KMA_FCST_URL]: f.kmaFcstOk }),
      }),
    failing: (http) => new KmaAdapter({ authKey: 'k', now, http }),
    memory: () => new FixedWeatherProvider([{ time: '2100', temperature: '1' }]),
    isModel: (r) => Array.isArray(r) && r.every((s) => typeof s.time === 'string'),
  },
  {
    port: 'AirQualityProvider',
    call: (p) => p.getCurrent(LOC),
    ok: () => new OpenMeteoAdapter({ http: httpReturning(f.openMeteoOk) }),
    failing: (http) => new OpenMeteoAdapter({ http }),
    memory: () =>
      new FixedAirQualityProvider({
        observedAt: 't',
        pm10: 1,
        pm25: 1,
        o3: null,
        no2: null,
        co: null,
        so2: null,
        grade: 1,
        index: null,
        source: 'mem',
      }),
    isModel: (r) => r === null || ('observedAt' in r && 'grade' in r && !('khaiGrade' in r)),
  },
  {
    port: 'MedicalFacilityProvider',
    call: (p) => p.search({ sido: '서울특별시' }),
    ok: () =>
      new NmcAdapter({
        endpoint: f.NMC_ENDPOINT,
        serviceKey: 's',
        http: httpReturning(f.nmcResponse([f.nmcItem(1)])),
      }),
    failing: (http) => new NmcAdapter({ endpoint: f.NMC_ENDPOINT, serviceKey: 's', http }),
    memory: () => new FixedMedicalFacilityProvider([{ id: 'A1', name: 'n', hours: [] }]),
    isModel: (r) =>
      Array.isArray(r) && r.every((x) => Array.isArray(x.hours) && !('dutyName' in x)),
  },
];

describe.each(PROVIDERS)('$port 계약', (spec) => {
  test.each([
    ['실제 어댑터', spec.ok],
    ['메모리 구현', spec.memory],
  ])('%s: 메서드를 갖추고 내부 모델을 준다', async (_, make) => {
    const impl = assertImplements(spec.port, make());
    expect(spec.isModel(await spec.call(impl))).toBe(true);
  });

  test.each(Object.keys(FAILURES))(
    '실제 어댑터: %s → ProviderUnavailable만 던진다',
    async (kind) => {
      const impl = spec.failing(FAILURES[kind]());
      let outcome;
      try {
        outcome = await spec.call(impl);
      } catch (err) {
        expect(err).toBeInstanceOf(ProviderUnavailable);
        return;
      }
      // 실패를 "자료 없음"으로 돌려주는 기존 동작(대기질 null, 의료시설 빈 목록)도 내부 모델이어야 한다.
      // 의료시설 오류 응답을 빈 목록으로 주는 동작은 #64에서 503으로 바꾼다.
      expect(spec.isModel(outcome)).toBe(true);
    },
  );
});

describe('조립', () => {
  test('createSafetyProviders는 세 포트를 모두 조립한다', () => {
    const p = createSafetyProviders({});
    assertImplements('WeatherProvider', p.weatherProvider);
    assertImplements('AirQualityProvider', p.airQualityProvider);
    assertImplements('MedicalFacilityProvider', p.medicalFacilityProvider);
  });

  test('계약을 못 갖춘 구현은 조립에서 거부된다', () => {
    expect(() => assertImplements('AirQualityProvider', { getLatest() {} })).toThrow(/getCurrent/);
  });

  test('대기질 제공자를 바꿔도 유스케이스 코드는 같다 (QR1.2)', async () => {
    // 다른 제공자(예: 에어코리아)를 흉내 낸 구현. 같은 포트만 지키면 된다.
    const otherAirQualityProvider = {
      getCurrent: async () => ({
        observedAt: '2026-12-10 21:00',
        pm10: 12,
        pm25: 7,
        o3: 0.03,
        no2: 0.01,
        co: 0.3,
        so2: 0.002,
        grade: 1,
        index: 45,
        source: 'other',
      }),
    };
    const result = await makeGetIntegratedWeather({
      ...createSafetyProviders({}),
      weatherProvider: new FixedWeatherProvider([]),
      airQualityProvider: otherAirQualityProvider,
    })(LOC);
    expect(result.airQuality).toEqual({
      message: '좋음 수준의 대기질입니다. 외부활동에 적합합니다.',
      pm10: 12,
      pm25: 7,
      grade: 1,
    });
  });
});
