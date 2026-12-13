/**
 * #63 (F9, D15, QR3.1): 기한, 재시도, Circuit Breaker, 캐시 래퍼.
 * 가짜 시계(jest fake timers)와 가짜 http로 돈다. 네트워크와 AWS를 쓰지 않는다.
 */
const { KmaAdapter } = require('../../../services/safety-info/adapters/kma/KmaAdapter');
const {
  OpenMeteoAdapter,
} = require('../../../services/safety-info/adapters/open-meteo/OpenMeteoAdapter');
const { NmcAdapter } = require('../../../services/safety-info/adapters/nmc/NmcAdapter');
const { InMemorySafetyCache } = require('data-access/adapters/memory/InMemorySafetyCache');
const {
  FixedWeatherProvider,
  FixedAirQualityProvider,
} = require('../../../services/safety-info/adapters/memory/FixedProviders');
const { ProviderUnavailable } = require('../../../services/safety-info/ports/ProviderUnavailable');
const { withDeadline } = require('../../../services/safety-info/resilience/withDeadline');
const { withRetry } = require('../../../services/safety-info/resilience/withRetry');
const {
  CircuitBreaker,
  withCircuitBreaker,
} = require('../../../services/safety-info/resilience/circuitBreaker');
const { withCache } = require('../../../services/safety-info/resilience/withCache');
const {
  weatherKey,
  airQualityKey,
  medicalKey,
  weatherStaleKey,
  airQualityStaleKey,
} = require('../../../services/safety-info/resilience/cacheKeys');
const {
  buildSafetyProviders,
  newBreakers,
  SETTINGS,
} = require('../../../services/safety-info/providers');
const { makeGetIntegratedWeather } = require('../../../services/safety-info/application/weather');
const { ERROR_CODES } = require('../../../src/utils/error');
const f = require('../../fixtures/safetyInfo');

const LOC = { lon: '127.077', lat: '37.541' };
const NOW = Date.parse('2026-12-10T12:30:00Z'); // KST 21:30

const networkError = () => Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
const httpError = (status) =>
  Object.assign(new Error(`status ${status}`), { response: { status, data: {} } });
const canceled = () => Object.assign(new Error('canceled'), { code: 'ERR_CANCELED' });

/**
 * URL별 응답을 정하는 가짜 http. 값이 함수면 (config, n)으로 불러 응답을 만든다(n: 그 URL 호출 순번).
 * { delayMs }는 그만큼 늦게 답하고, signal이 끊기면 axios처럼 ERR_CANCELED로 실패한다.
 */
const fakeHttp = (routes) => {
  const calls = [];
  const counts = {};
  const get = (url, config = {}) => {
    calls.push({ url, config });
    counts[url] = (counts[url] || 0) + 1;
    let r = routes[url];
    if (typeof r === 'function') r = r(config, counts[url]);
    if (r && r.delayMs) {
      return new Promise((resolve, reject) => {
        const t = setTimeout(() => resolve({ status: 200, data: r.data }), r.delayMs);
        config.signal?.addEventListener('abort', () => {
          clearTimeout(t);
          reject(canceled());
        });
      });
    }
    if (r instanceof Error) return Promise.reject(r);
    return Promise.resolve({ status: 200, data: r });
  };
  return { get, calls };
};

// #143: 격자 변환은 로컬 계산이라 기상청은 예보 조회만 부른다.
const kmaRoutes = { [f.KMA_FCST_URL]: f.kmaFcstOk };
const urls = (http) => http.calls.map((c) => c.url);

/** 실제 어댑터 + 실제 래퍼 조립. 시계는 jest 가짜 시계(Date.now)를 쓴다. */
const build = ({ weatherHttp, airHttp, medicalHttp, cache = null, breakers = newBreakers() }) =>
  buildSafetyProviders(
    {
      weather: new KmaAdapter({ authKey: 'k', http: weatherHttp || fakeHttp(kmaRoutes) }),
      airQuality: new OpenMeteoAdapter({
        http: airHttp || fakeHttp({ [f.OPEN_METEO_URL]: f.openMeteoOk }),
      }),
      medical: new NmcAdapter({
        endpoint: f.NMC_ENDPOINT,
        serviceKey: 's',
        http: medicalHttp || fakeHttp({ [f.NMC_URL]: f.nmcResponse([f.nmcItem(1)]) }),
      }),
    },
    { cache, breakers, random: () => 0.5 },
  );

beforeEach(() => {
  jest.useFakeTimers({ now: NOW });
});

afterEach(() => {
  jest.useRealTimers();
});

describe('요청 기한 3초 (QR3.1)', () => {
  test('외부 API 하나가 10초 지연돼도 3초에 나머지 정보로 응답한다', async () => {
    const weatherHttp = fakeHttp({ [f.KMA_FCST_URL]: { delayMs: 10_000, data: f.kmaFcstOk } });
    const providers = build({ weatherHttp });
    const started = Date.now();

    let settledAt;
    const pending = makeGetIntegratedWeather(providers)(LOC).then((r) => {
      settledAt = Date.now();
      return r;
    });
    await jest.advanceTimersByTimeAsync(SETTINGS.budgetMs);
    const result = await pending;

    expect(settledAt - started).toBeLessThanOrEqual(SETTINGS.budgetMs);
    expect(result.weather).toBeNull();
    expect(result.airQuality).toMatchObject({ pm10: 31.4, grade: 2 });
  });

  test('계속 멈추면 시도당 timeout으로 한 번 끊고 재시도한 뒤 3초에 timeout으로 실패한다', async () => {
    const weatherHttp = fakeHttp({ [f.KMA_FCST_URL]: { delayMs: 10_000, data: f.kmaFcstOk } });
    const { weatherProvider } = build({ weatherHttp });
    const started = Date.now();

    const pending = weatherProvider.getForecast(LOC).catch((e) => e);
    await jest.advanceTimersByTimeAsync(SETTINGS.budgetMs);
    const error = await pending;

    expect(error).toBeInstanceOf(ProviderUnavailable);
    expect(error).toMatchObject({
      reason: 'timeout',
      transient: false, // 요청 기한 자체가 지났다
      code: ERROR_CODES.WEATHER_API_ERROR,
      statusCode: 500,
    });
    expect(Date.now() - started).toBe(SETTINGS.budgetMs);
    // 1차: 시도당 1.5초. 대기 200ms 뒤 2차: 남은 1.3초(시도당 timeout보다 짧아 요청 기한이 끝)
    const retryDelay = SETTINGS.retryBaseDelayMs; // random 0.5 → 1배
    expect(weatherHttp.calls.map((c) => c.config.timeout)).toEqual([
      SETTINGS.attemptTimeoutMs,
      SETTINGS.budgetMs - SETTINGS.attemptTimeoutMs - retryDelay,
    ]);
    expect(weatherHttp.calls.every((c) => c.config.signal.aborted)).toBe(true);
  });

  test('격자 변환은 외부 호출 없이 계산하고 예보 조회만 1번 부른다 (#143)', async () => {
    const weatherHttp = fakeHttp(kmaRoutes);
    const { weatherProvider } = build({ weatherHttp });

    await weatherProvider.getForecast(LOC);

    expect(urls(weatherHttp)).toEqual([f.KMA_FCST_URL]);
    expect(weatherHttp.calls[0].config.params).toMatchObject({ nx: 62, ny: 126 });
    expect(weatherHttp.calls[0].config.timeout).toBe(SETTINGS.attemptTimeoutMs);
  });

  test('withDeadline은 이미 지난 기한이면 부르지 않는다', async () => {
    const inner = new FixedWeatherProvider([]);
    const wrapped = withDeadline('WeatherProvider', inner, { provider: 'weather', budgetMs: 3000 });
    await expect(wrapped.getForecast(LOC, { deadlineAt: Date.now() - 1 })).rejects.toMatchObject({
      reason: 'timeout',
    });
    expect(inner.calls).toEqual([]);
  });
});

describe('시도당 timeout (#143)', () => {
  test('1차 시도가 멈추면 1.5초에 끊고 재시도해 기한 안에 성공한다', async () => {
    const weatherHttp = fakeHttp({
      [f.KMA_FCST_URL]: (_config, n) =>
        n === 1 ? { delayMs: 10_000, data: f.kmaFcstOk } : f.kmaFcstOk,
    });
    const { weatherProvider } = build({ weatherHttp });
    const started = Date.now();

    const pending = weatherProvider.getForecast(LOC);
    await jest.advanceTimersByTimeAsync(SETTINGS.attemptTimeoutMs + SETTINGS.retryBaseDelayMs);
    const slots = await pending;

    expect(slots.length).toBeGreaterThan(0);
    expect(Date.now() - started).toBe(SETTINGS.attemptTimeoutMs + SETTINGS.retryBaseDelayMs);
    expect(weatherHttp.calls).toHaveLength(2);
    expect(weatherHttp.calls[0].config.signal.aborted).toBe(true);
  });

  test('시도당 timeout으로 끊긴 실패는 재시도 대상(transient), 요청 기한으로 끊긴 실패는 아니다', async () => {
    const hang = {
      getForecast: (_loc, { signal }) =>
        new Promise((_, reject) => {
          signal.addEventListener('abort', () => reject(canceled()));
        }),
    };
    const wrapped = withDeadline('WeatherProvider', hang, {
      provider: 'weather',
      budgetMs: 3000,
      attemptTimeoutMs: 1500,
    });

    const byAttempt = wrapped.getForecast(LOC, {}).catch((e) => e);
    await jest.advanceTimersByTimeAsync(1500);
    expect(await byAttempt).toMatchObject({ reason: 'timeout', transient: true });

    // 남은 기한(1초)이 시도당 timeout(1.5초)보다 짧으면 기한이 우선이고 재시도 대상이 아니다.
    const byDeadline = wrapped.getForecast(LOC, { deadlineAt: Date.now() + 1000 }).catch((e) => e);
    await jest.advanceTimersByTimeAsync(1000);
    expect(await byDeadline).toMatchObject({ reason: 'timeout', transient: false });
  });

  test('안쪽에는 시도의 기한을 넘겨 axios timeout도 같은 시각에 끝난다', async () => {
    const seen = [];
    const inner = { getForecast: async (_loc, options) => seen.push(options.deadlineAt) && [] };
    const wrapped = withDeadline('WeatherProvider', inner, {
      provider: 'weather',
      budgetMs: 3000,
      attemptTimeoutMs: 1500,
    });
    await wrapped.getForecast(LOC, {});
    await wrapped.getForecast(LOC, { deadlineAt: Date.now() + 1000 });
    expect(seen).toEqual([Date.now() + 1500, Date.now() + 1000]);
  });

  test('재시도할 시간이 모자라면 시도당 timeout 뒤 바로 실패한다', async () => {
    const weatherHttp = fakeHttp({ [f.KMA_FCST_URL]: { delayMs: 10_000, data: f.kmaFcstOk } });
    const { weatherProvider } = build({ weatherHttp });
    // 남은 1.7초: 1차 1.5초 뒤 0.2초 남음 < 대기 0.2초 + 최소 시도 0.3초
    const pending = weatherProvider
      .getForecast(LOC, { deadlineAt: Date.now() + 1700 })
      .catch((e) => e);
    await jest.advanceTimersByTimeAsync(1500);
    expect(await pending).toMatchObject({ reason: 'timeout' });
    expect(weatherHttp.calls).toHaveLength(1);
  });

  test('시도당 timeout이 없으면 전처럼 남은 기한 전체를 한 시도에 쓴다', async () => {
    const seen = [];
    const inner = { getForecast: async (_loc, options) => seen.push(options.deadlineAt) && [] };
    const wrapped = withDeadline('WeatherProvider', inner, { provider: 'weather', budgetMs: 3000 });
    await wrapped.getForecast(LOC, {});
    expect(seen).toEqual([Date.now() + 3000]);
  });
});

describe('재시도 (일시 오류만 1회)', () => {
  const retrying = (inner, overrides = {}) =>
    withRetry('AirQualityProvider', inner, {
      provider: 'airQuality',
      budgetMs: 3000,
      retries: 1,
      baseDelayMs: 200,
      minAttemptMs: 300,
      random: () => 0.5,
      ...overrides,
    });

  const failingOnce = (error) =>
    new FixedAirQualityProvider((_, n = 0) => {
      failingOnce.n = (failingOnce.n || 0) + 1;
      if (failingOnce.n === 1) throw error;
      return { grade: 1 };
    });

  test.each([
    ['HTTP 503', httpError(503)],
    ['네트워크 오류', networkError()],
  ])('%s → 한 번 다시 불러 성공한다', async (_, cause) => {
    const http = fakeHttp({
      [f.OPEN_METEO_URL]: (config, n) => (n === 1 ? cause : f.openMeteoOk),
    });
    const { airQualityProvider } = build({ airHttp: http });

    const pending = airQualityProvider.getCurrent(LOC);
    await jest.advanceTimersByTimeAsync(200);
    await expect(pending).resolves.toMatchObject({ pm10: 31.4 });
    expect(http.calls).toHaveLength(2);
  });

  test.each([
    ['HTTP 429', httpError(429)],
    ['HTTP 400', httpError(400)],
  ])('%s → 다시 부르지 않는다', async (_, cause) => {
    const http = fakeHttp({ [f.OPEN_METEO_URL]: cause });
    const { airQualityProvider } = build({ airHttp: http });
    await expect(airQualityProvider.getCurrent(LOC)).rejects.toBeInstanceOf(ProviderUnavailable);
    expect(http.calls).toHaveLength(1);
  });

  test('응답 형식 오류(일시 오류 아님) → 다시 부르지 않는다', async () => {
    const http = fakeHttp({ [f.KMA_FCST_URL]: {} });
    const { weatherProvider } = build({ weatherHttp: http });
    await expect(weatherProvider.getForecast(LOC)).rejects.toMatchObject({
      code: ERROR_CODES.WEATHER_API_ERROR,
    });
    expect(http.calls).toHaveLength(1);
  });

  test('계속 실패하면 1회만 재시도하고 마지막 오류를 던진다', async () => {
    const http = fakeHttp({ [f.OPEN_METEO_URL]: httpError(502) });
    const { airQualityProvider } = build({ airHttp: http });
    const pending = airQualityProvider.getCurrent(LOC).catch((e) => e);
    await jest.advanceTimersByTimeAsync(200);
    const error = await pending;
    expect(error).toMatchObject({ code: ERROR_CODES.AIRKOREA_API_ERROR, statusCode: 502 });
    expect(http.calls).toHaveLength(2);
  });

  test('남은 기한이 대기 + 최소 호출 시간보다 짧으면 재시도하지 않는다', async () => {
    const inner = new FixedAirQualityProvider(() => {
      throw new ProviderUnavailable('airQuality', {
        code: ERROR_CODES.AIRKOREA_API_ERROR,
        cause: networkError(),
      });
    });
    const wrapped = retrying(inner);
    await expect(
      wrapped.getCurrent(LOC, { deadlineAt: Date.now() + 400 }), // 200 + 300 > 400
    ).rejects.toBeInstanceOf(ProviderUnavailable);
    expect(inner.calls).toHaveLength(1);
  });

  test('대기 시간에 jitter를 섞는다 (0.5~1.5배)', async () => {
    const sleeps = [];
    const inner = failingOnce(
      new ProviderUnavailable('airQuality', {
        code: ERROR_CODES.AIRKOREA_API_ERROR,
        cause: networkError(),
      }),
    );
    for (const random of [0, 0.999]) {
      failingOnce.n = 0;
      const wrapped = retrying(inner, {
        random: () => random,
        sleep: async (ms) => sleeps.push(ms),
      });
      await wrapped.getCurrent(LOC);
    }
    expect(sleeps).toEqual([100, 300]);
  });
});

describe('Circuit Breaker (연속 5회 실패 → 30초 차단)', () => {
  const failing = () =>
    new FixedWeatherProvider(() => {
      throw new ProviderUnavailable('weather', { code: ERROR_CODES.WEATHER_API_ERROR });
    });

  const breakerFor = () =>
    new CircuitBreaker({
      failureThreshold: SETTINGS.failureThreshold,
      openMs: SETTINGS.openMs,
    });

  const wrap = (inner, breaker) =>
    withCircuitBreaker('WeatherProvider', inner, { provider: 'weather', breaker });

  test('5회 연속 실패 뒤 30초 동안 외부를 부르지 않는다', async () => {
    const inner = failing();
    const breaker = breakerFor();
    const wrapped = wrap(inner, breaker);

    for (let i = 0; i < 5; i += 1) {
      await expect(wrapped.getForecast(LOC)).rejects.toMatchObject({ reason: 'upstream' });
    }
    expect(breaker.state).toBe('open');

    for (let i = 0; i < 3; i += 1) {
      await expect(wrapped.getForecast(LOC)).rejects.toMatchObject({
        reason: 'circuit_open',
        code: ERROR_CODES.WEATHER_API_ERROR,
        statusCode: 500,
      });
    }
    jest.advanceTimersByTime(SETTINGS.openMs - 1);
    await expect(wrapped.getForecast(LOC)).rejects.toMatchObject({ reason: 'circuit_open' });
    expect(inner.calls).toHaveLength(5);
  });

  test('30초 뒤 시험 호출 1번: 성공하면 닫힌다', async () => {
    let healthy = false;
    const inner = new FixedWeatherProvider(() => {
      if (!healthy)
        throw new ProviderUnavailable('weather', { code: ERROR_CODES.WEATHER_API_ERROR });
      return [{ time: '2100' }];
    });
    const breaker = breakerFor();
    const wrapped = wrap(inner, breaker);
    for (let i = 0; i < 5; i += 1) await wrapped.getForecast(LOC).catch(() => {});

    jest.advanceTimersByTime(SETTINGS.openMs);
    healthy = true;
    await expect(wrapped.getForecast(LOC)).resolves.toEqual([{ time: '2100' }]);
    expect(breaker.state).toBe('closed');
    expect(inner.calls).toHaveLength(6);
  });

  test('시험 호출이 실패하면 다시 30초 차단한다', async () => {
    const inner = failing();
    const breaker = breakerFor();
    const wrapped = wrap(inner, breaker);
    for (let i = 0; i < 5; i += 1) await wrapped.getForecast(LOC).catch(() => {});

    jest.advanceTimersByTime(SETTINGS.openMs);
    await expect(wrapped.getForecast(LOC)).rejects.toMatchObject({ reason: 'upstream' });
    await expect(wrapped.getForecast(LOC)).rejects.toMatchObject({ reason: 'circuit_open' });
    expect(inner.calls).toHaveLength(6);
  });

  test('시험 호출 중에는 다른 호출을 막는다 (half_open에서 1개만)', async () => {
    const breaker = breakerFor();
    for (let i = 0; i < 5; i += 1) breaker.onFailure();
    jest.advanceTimersByTime(SETTINGS.openMs);
    expect(breaker.tryAcquire()).toBe(true);
    expect(breaker.tryAcquire()).toBe(false);
  });

  test('중간에 성공하면 연속 실패 수가 초기화된다', async () => {
    const breaker = breakerFor();
    for (let i = 0; i < 4; i += 1) breaker.onFailure();
    breaker.onSuccess();
    for (let i = 0; i < 4; i += 1) breaker.onFailure();
    expect(breaker.state).toBe('closed');
  });

  test('자료 없음(null)은 실패로 세지 않는다', async () => {
    const breaker = breakerFor();
    const wrapped = withCircuitBreaker('AirQualityProvider', new FixedAirQualityProvider(null), {
      provider: 'airQuality',
      breaker,
    });
    for (let i = 0; i < 6; i += 1) await expect(wrapped.getCurrent(LOC)).resolves.toBeNull();
    expect(breaker.state).toBe('closed');
  });

  test('조립된 Provider: 기한 초과도 실패로 세어 5번 뒤 차단한다', async () => {
    const weatherHttp = fakeHttp({ [f.KMA_FCST_URL]: { delayMs: 10_000, data: '' } });
    const { weatherProvider } = build({ weatherHttp });
    for (let i = 0; i < 5; i += 1) {
      const p = weatherProvider.getForecast(LOC).catch((e) => e);
      await jest.advanceTimersByTimeAsync(SETTINGS.budgetMs);
      expect(await p).toMatchObject({ reason: 'timeout' });
    }
    await expect(weatherProvider.getForecast(LOC)).rejects.toMatchObject({
      reason: 'circuit_open',
    });
    // 요청마다 시도당 timeout 1회 + 재시도 1회(#143). 차단 뒤에는 부르지 않는다.
    expect(weatherHttp.calls).toHaveLength(10);
  });
});

describe('캐시 (Cache-Aside)', () => {
  test('같은 격자·시각의 두 번째 요청부터 외부 호출이 없다', async () => {
    const weatherHttp = fakeHttp(kmaRoutes);
    const airHttp = fakeHttp({ [f.OPEN_METEO_URL]: f.openMeteoOk });
    const cache = new InMemorySafetyCache();
    const providers = build({ weatherHttp, airHttp, cache });
    const run = makeGetIntegratedWeather(providers);

    const first = await run(LOC);
    const callsAfterFirst = weatherHttp.calls.length + airHttp.calls.length;
    const second = await run({ lon: '127.0771', lat: '37.5412' }); // 같은 칸(0.01°)

    expect(callsAfterFirst).toBe(2); // 예보, 대기질 (#143: 격자는 로컬 계산)
    expect(weatherHttp.calls.length + airHttp.calls.length).toBe(2);
    expect(second).toEqual(first);
  });

  test('TTL(1시간)이 지나면 다시 부른다', async () => {
    const airHttp = fakeHttp({ [f.OPEN_METEO_URL]: f.openMeteoOk });
    const { airQualityProvider } = build({ airHttp, cache: new InMemorySafetyCache() });
    await airQualityProvider.getCurrent(LOC);
    jest.advanceTimersByTime(SETTINGS.ttlMs.airQuality);
    await airQualityProvider.getCurrent(LOC);
    expect(airHttp.calls).toHaveLength(2);
  });

  test('다른 칸이면 따로 부른다', async () => {
    const airHttp = fakeHttp({ [f.OPEN_METEO_URL]: f.openMeteoOk });
    const { airQualityProvider } = build({ airHttp, cache: new InMemorySafetyCache() });
    await airQualityProvider.getCurrent(LOC);
    await airQualityProvider.getCurrent({ lon: '127.10', lat: '37.541' });
    expect(airHttp.calls).toHaveLength(2);
  });

  test('의료시설: 같은 조건이면 1일 동안 캐시에서 답한다', async () => {
    const medicalHttp = fakeHttp({ [f.NMC_URL]: f.nmcResponse([f.nmcItem(1)]) });
    const { medicalFacilityProvider } = build({ medicalHttp, cache: new InMemorySafetyCache() });
    const a = await medicalFacilityProvider.search({ sido: '서울특별시', sigungu: '광진구' });
    jest.advanceTimersByTime(SETTINGS.ttlMs.medical - 1);
    const b = await medicalFacilityProvider.search({ sigungu: '광진구', sido: '서울특별시' });
    expect(b).toEqual(a);
    expect(medicalHttp.calls).toHaveLength(1);
  });

  test.each([
    ['대기질 자료 없음(null)', 'airQuality'],
    ['의료시설 빈 목록', 'medical'],
  ])('%s은 저장하지 않는다', async (_, kind) => {
    const cache = new InMemorySafetyCache();
    const put = jest.spyOn(cache, 'put');
    const providers = build({
      cache,
      airHttp: fakeHttp({ [f.OPEN_METEO_URL]: f.openMeteoNoHourly }),
      medicalHttp: fakeHttp({ [f.NMC_URL]: f.nmcResponse(undefined) }),
    });
    if (kind === 'airQuality') await providers.airQualityProvider.getCurrent(LOC);
    else await providers.medicalFacilityProvider.search({ sido: '서울특별시' });
    expect(put).not.toHaveBeenCalled();
  });

  test('외부 실패는 저장하지 않고 그대로 던진다', async () => {
    const cache = new InMemorySafetyCache();
    const put = jest.spyOn(cache, 'put');
    const { airQualityProvider } = build({
      cache,
      airHttp: fakeHttp({ [f.OPEN_METEO_URL]: httpError(400) }),
    });
    await expect(airQualityProvider.getCurrent(LOC)).rejects.toBeInstanceOf(ProviderUnavailable);
    expect(put).not.toHaveBeenCalled();
  });

  test('캐시 적중이면 차단 중이어도 답한다', async () => {
    const breakers = newBreakers();
    const airHttp = fakeHttp({ [f.OPEN_METEO_URL]: f.openMeteoOk });
    const { airQualityProvider } = build({ airHttp, cache: new InMemorySafetyCache(), breakers });
    await airQualityProvider.getCurrent(LOC);
    breakers.airQuality.open();
    await expect(airQualityProvider.getCurrent(LOC)).resolves.toMatchObject({ pm10: 31.4 });
  });

  test('캐시 저장소 오류는 삼키고 외부에서 답한다 (fail-open)', async () => {
    const broken = {
      get: jest.fn().mockRejectedValue(new Error('AccessDenied')),
      put: jest.fn().mockRejectedValue(new Error('AccessDenied')),
    };
    const inner = new FixedAirQualityProvider({ grade: 1 });
    const wrapped = withCache('AirQualityProvider', inner, {
      provider: 'airQuality',
      cache: broken,
      keyOf: airQualityKey,
      ttlMs: 1000,
    });
    await expect(wrapped.getCurrent(LOC)).resolves.toEqual({ grade: 1 });
    expect(broken.get).toHaveBeenCalled();
    expect(broken.put).toHaveBeenCalled();
  });

  test('저장 시 만료 시각은 지금 + TTL (UTC ISO 8601)', async () => {
    const cache = new InMemorySafetyCache();
    const put = jest.spyOn(cache, 'put');
    const { airQualityProvider } = build({ cache });
    await airQualityProvider.getCurrent(LOC);
    expect(put.mock.calls[0][0].expiresAt).toBe(
      new Date(NOW + SETTINGS.ttlMs.airQuality).toISOString(),
    );
  });
});

describe('stale 캐시로 대신 응답 (#64, D16)', () => {
  const HOUR = 60 * 60 * 1000;

  test('외부가 실패하면 만료된 값을 주고 onStale을 부른다', async () => {
    const cache = new InMemorySafetyCache();
    let fail = false;
    const inner = new FixedAirQualityProvider(() => {
      if (fail) throw ProviderUnavailable.of('airQuality', 'timeout');
      return { grade: 1 };
    });
    const wrapped = withCache('AirQualityProvider', inner, {
      provider: 'airQuality',
      cache,
      keyOf: airQualityKey,
      staleKeyOf: airQualityStaleKey,
      ttlMs: HOUR,
    });
    await wrapped.getCurrent(LOC);
    jest.advanceTimersByTime(2 * HOUR);
    fail = true;

    const onStale = jest.fn();
    await expect(wrapped.getCurrent(LOC, { onStale })).resolves.toEqual({ grade: 1 });
    expect(onStale).toHaveBeenCalledWith({
      provider: 'airQuality',
      expiresAt: new Date(NOW + HOUR).toISOString(),
      reason: 'timeout',
    });
  });

  test('유효한 캐시 적중이나 외부 성공이면 onStale을 부르지 않는다', async () => {
    const onStale = jest.fn();
    const { airQualityProvider } = build({ cache: new InMemorySafetyCache() });
    await airQualityProvider.getCurrent(LOC, { onStale });
    await airQualityProvider.getCurrent(LOC, { onStale });
    expect(onStale).not.toHaveBeenCalled();
  });

  test('차단(circuit open) 중에도 stale 값을 준다', async () => {
    const breakers = newBreakers();
    const { airQualityProvider } = build({ cache: new InMemorySafetyCache(), breakers });
    await airQualityProvider.getCurrent(LOC);
    jest.advanceTimersByTime(2 * HOUR);
    breakers.airQuality.open();
    const onStale = jest.fn();
    await expect(airQualityProvider.getCurrent(LOC, { onStale })).resolves.toMatchObject({
      pm10: 31.4,
    });
    expect(onStale.mock.calls[0][0].reason).toBe('circuit_open');
  });

  test('기한 초과(외부 10초 지연)에도 3초에 stale 값을 준다', async () => {
    const cache = new InMemorySafetyCache();
    await build({ cache }).airQualityProvider.getCurrent(LOC);
    jest.advanceTimersByTime(2 * HOUR);
    const slow = fakeHttp({ [f.OPEN_METEO_URL]: { delayMs: 10000, data: f.openMeteoOk } });
    const { airQualityProvider } = build({ cache, airHttp: slow });

    const onStale = jest.fn();
    const started = Date.now();
    const pending = airQualityProvider.getCurrent(LOC, { onStale });
    await jest.advanceTimersByTimeAsync(SETTINGS.budgetMs);
    await expect(pending).resolves.toMatchObject({ pm10: 31.4 });
    expect(Date.now() - started).toBe(SETTINGS.budgetMs);
    expect(onStale.mock.calls[0][0].reason).toBe('timeout');
  });

  test('stale 값도 없으면 원래 실패를 그대로 던진다', async () => {
    const { airQualityProvider } = build({
      cache: new InMemorySafetyCache(),
      airHttp: fakeHttp({ [f.OPEN_METEO_URL]: httpError(400) }),
    });
    await expect(airQualityProvider.getCurrent(LOC)).rejects.toBeInstanceOf(ProviderUnavailable);
  });

  test('보존 기간(만료 + 1일)이 지나면 stale로 쓰지 않는다', async () => {
    const cache = new InMemorySafetyCache();
    await build({ cache }).airQualityProvider.getCurrent(LOC);
    jest.advanceTimersByTime(SETTINGS.ttlMs.airQuality + 24 * HOUR);
    const { airQualityProvider } = build({
      cache,
      airHttp: fakeHttp({ [f.OPEN_METEO_URL]: httpError(400) }),
    });
    await expect(airQualityProvider.getCurrent(LOC)).rejects.toBeInstanceOf(ProviderUnavailable);
  });

  test('ProviderUnavailable이 아닌 오류(코드 결함)는 stale로 덮지 않는다', async () => {
    const cache = new InMemorySafetyCache();
    let fail = false;
    const inner = new FixedAirQualityProvider(() => {
      if (fail) throw new TypeError('bug');
      return { grade: 1 };
    });
    const wrapped = withCache('AirQualityProvider', inner, {
      provider: 'airQuality',
      cache,
      keyOf: airQualityKey,
      ttlMs: HOUR,
    });
    await wrapped.getCurrent(LOC);
    jest.advanceTimersByTime(2 * HOUR);
    fail = true;
    await expect(wrapped.getCurrent(LOC)).rejects.toBeInstanceOf(TypeError);
  });

  test('stale 읽기 오류는 삼키고 원래 실패를 던진다 (fail-open)', async () => {
    const broken = {
      get: jest.fn().mockRejectedValue(new Error('AccessDenied')),
      put: jest.fn().mockResolvedValue(),
    };
    const inner = new FixedAirQualityProvider(() => {
      throw ProviderUnavailable.of('airQuality', 'timeout');
    });
    const wrapped = withCache('AirQualityProvider', inner, {
      provider: 'airQuality',
      cache: broken,
      keyOf: airQualityKey,
      ttlMs: HOUR,
    });
    await expect(wrapped.getCurrent(LOC)).rejects.toMatchObject({ reason: 'timeout' });
    expect(broken.get).toHaveBeenCalledWith(expect.any(String), { allowStale: true });
  });

  test('성공한 값은 시각 칸 키와 stale 키에 같은 만료 시각으로 저장한다', async () => {
    const cache = new InMemorySafetyCache();
    const put = jest.spyOn(cache, 'put');
    await build({ cache }).weatherProvider.getForecast(LOC);
    expect(put.mock.calls.map(([e]) => e.key)).toEqual([
      'weather:v1:37.54:127.08:202612102000',
      'weather:v1:37.54:127.08:latest',
    ]);
    expect(new Set(put.mock.calls.map(([e]) => e.expiresAt)).size).toBe(1);
  });

  test('의료시설은 시각 칸이 없어 같은 키 하나에만 저장한다', async () => {
    const cache = new InMemorySafetyCache();
    const put = jest.spyOn(cache, 'put');
    await build({ cache }).medicalFacilityProvider.search({ sido: '서울특별시' });
    expect(put).toHaveBeenCalledTimes(1);
  });
});

describe('캐시 키', () => {
  test('날씨: 좌표 0.01° 칸 + 기상청 발표 시각', () => {
    expect(weatherKey(LOC, NOW)).toBe('weather:v1:37.54:127.08:202612102000');
    // 45분이 지나면 다음 발표 시각
    expect(weatherKey(LOC, Date.parse('2026-12-10T12:45:00Z'))).toBe(
      'weather:v1:37.54:127.08:202612102100',
    );
  });

  test('대기질: 좌표 칸 + KST 시각', () => {
    expect(airQualityKey(LOC, NOW)).toBe('airquality:v1:37.54:127.08:2026-12-10T21');
  });

  test('stale 키: 시각 칸 없이 좌표 칸만 (#64)', () => {
    expect(weatherStaleKey(LOC)).toBe('weather:v1:37.54:127.08:latest');
    expect(airQualityStaleKey(LOC)).toBe('airquality:v1:37.54:127.08:latest');
    expect(weatherStaleKey({ lon: 'abc', lat: '37' })).toBeNull();
  });

  test('의료시설: 조건 순서와 무관, 빈 값 제외', () => {
    expect(medicalKey({ sigungu: '광진구', sido: '서울특별시', name: undefined })).toBe(
      medicalKey({ sido: '서울특별시', sigungu: '광진구' }),
    );
  });

  test.each([
    ['숫자가 아닌 좌표', () => weatherKey({ lon: 'abc', lat: '37' }, NOW)],
    ['빈 조건', () => medicalKey({})],
    ['너무 긴 조건', () => medicalKey({ name: 'x'.repeat(600) })],
  ])('%s → 키 없음(캐시 건너뜀)', (_, make) => {
    expect(make()).toBeNull();
  });
});
