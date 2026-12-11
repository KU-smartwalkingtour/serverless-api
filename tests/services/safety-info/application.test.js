/**
 * #62: safety-info 유스케이스 단위 테스트. 고정 응답 Provider(메모리 구현)만 쓴다.
 * axios, 외부 응답 형식, 환경 변수 없이 돈다.
 */
const {
  makeGetIntegratedWeather,
  makeGetWeatherForecast,
  makeGetAirQuality,
} = require('../../../services/safety-info/application/weather');
const {
  makeSearchMedicalFacilities,
} = require('../../../services/safety-info/application/medical');
const {
  FixedWeatherProvider,
  FixedAirQualityProvider,
  FixedMedicalFacilityProvider,
} = require('../../../services/safety-info/adapters/memory/FixedProviders');
const { ProviderUnavailable } = require('../../../services/safety-info/ports/ProviderUnavailable');
const { ERROR_CODES } = require('../../../src/utils/error');

const LOC = { lon: '127.077', lat: '37.541' };

const forecast = [
  {
    time: '2100',
    temperature: '0',
    humidity: '60',
    windSpeed: '2',
    skyCondition: '1',
    precipitationType: '0',
    precipitation: '강수없음',
  },
  { time: '2200', temperature: '-1', humidity: '85' },
];

const airQuality = {
  observedAt: '2026-12-10T00:00',
  pm10: 31.4,
  pm25: 18.2,
  o3: 0.0112,
  no2: 0.0221,
  co: 0.25,
  so2: 0.0023,
  grade: 3,
  index: null,
  source: 'test',
};

/** 캐시 래퍼가 외부 실패 대신 stale 값을 준 것처럼 onStale을 부르고 값을 준다 */
const staleAnswer = (value) => (_arg, options) => {
  options.onStale({ provider: 'test', expiresAt: '2026-12-10T11:00:00.000Z', reason: 'timeout' });
  return value;
};

const down = (provider) => () => {
  throw new ProviderUnavailable(provider, {
    code: ERROR_CODES.WEATHER_API_ERROR,
  });
};

describe('GetIntegratedWeather', () => {
  test('첫 예보 시각과 대기질을 요약한다', async () => {
    const weatherProvider = new FixedWeatherProvider(forecast);
    const airQualityProvider = new FixedAirQualityProvider(airQuality);
    const result = await makeGetIntegratedWeather({
      weatherProvider,
      airQualityProvider,
    })(LOC);

    expect(result).toEqual({
      weather: {
        temperature: '0',
        humidity: '60',
        windSpeed: '2',
        precipitation: '강수없음',
        skyCondition: '1',
        precipitationType: '0',
      },
      airQuality: {
        message: '나쁨 수준의 대기질입니다. 외부활동을 자제하세요.',
        pm10: 31.4,
        pm25: 18.2,
        grade: 3,
      },
      sources: { weather: 'ok', airQuality: 'ok' },
    });
    expect(weatherProvider.calls).toEqual([LOC]);
    expect(airQualityProvider.calls).toEqual([LOC]);
  });

  test('한쪽이 실패하면 그쪽만 null, sources에 unavailable (D16)', async () => {
    const result = await makeGetIntegratedWeather({
      weatherProvider: new FixedWeatherProvider(down('weather')),
      airQualityProvider: new FixedAirQualityProvider(airQuality),
    })(LOC);
    expect(result.weather).toBeNull();
    expect(result.airQuality.grade).toBe(3);
    expect(result.sources).toEqual({ weather: 'unavailable', airQuality: 'ok' });
  });

  test('캐시가 stale 값을 주면 값은 그대로, sources에 stale (D16)', async () => {
    const result = await makeGetIntegratedWeather({
      weatherProvider: new FixedWeatherProvider(staleAnswer(forecast)),
      airQualityProvider: new FixedAirQualityProvider(down('airQuality')),
    })(LOC);
    expect(result.weather.temperature).toBe('0');
    expect(result.airQuality).toBeNull();
    expect(result.sources).toEqual({ weather: 'stale', airQuality: 'unavailable' });
  });

  test('예보가 비었거나 대기질 자료가 없으면 null', async () => {
    const result = await makeGetIntegratedWeather({
      weatherProvider: new FixedWeatherProvider([]),
      airQualityProvider: new FixedAirQualityProvider(null),
    })(LOC);
    expect(result).toEqual({
      weather: null,
      airQuality: null,
      sources: { weather: 'unavailable', airQuality: 'unavailable' },
    });
  });

  test('둘 다 실패하면 ProviderUnavailable(WEATHER_API_ERROR) (HTTP에서 503)', async () => {
    const run = makeGetIntegratedWeather({
      weatherProvider: new FixedWeatherProvider(down('weather')),
      airQualityProvider: new FixedAirQualityProvider(down('airQuality')),
    });
    const error = await run(LOC).catch((e) => e);
    expect(error).toBeInstanceOf(ProviderUnavailable);
    expect(error).toMatchObject({ code: ERROR_CODES.WEATHER_API_ERROR, provider: 'weather' });
  });

  test('좌표가 없으면 Provider를 부르지 않고 400', async () => {
    const weatherProvider = new FixedWeatherProvider(forecast);
    const airQualityProvider = new FixedAirQualityProvider(airQuality);
    const run = makeGetIntegratedWeather({ weatherProvider, airQualityProvider });
    await expect(run({ lon: '127' })).rejects.toMatchObject({ statusCode: 400 });
    expect(weatherProvider.calls).toEqual([]);
    expect(airQualityProvider.calls).toEqual([]);
  });

  test.each([
    [1, '좋음 수준의 대기질입니다. 외부활동에 적합합니다.'],
    [2, '보통 수준의 대기질입니다. 민감한 분들은 주의하세요.'],
    [5, '매우 나쁨 수준의 대기질입니다. 외출을 삼가세요.'],
    [null, '보통 수준의 대기질입니다. 민감한 분들은 주의하세요.'],
    [42, '보통 수준의 대기질입니다. 민감한 분들은 주의하세요.'],
  ])('등급 %p 문구', async (grade, message) => {
    const result = await makeGetIntegratedWeather({
      weatherProvider: new FixedWeatherProvider([]),
      airQualityProvider: new FixedAirQualityProvider({ ...airQuality, grade }),
    })(LOC);
    expect(result.airQuality.message).toBe(message);
  });
});

describe('GetWeatherForecast', () => {
  test('Provider의 예보를 그대로 준다', async () => {
    const run = makeGetWeatherForecast({
      weatherProvider: new FixedWeatherProvider(forecast),
    });
    await expect(run(LOC)).resolves.toEqual({ forecast, source: 'ok' });
  });

  test('캐시가 stale 값을 주면 source가 stale', async () => {
    const run = makeGetWeatherForecast({
      weatherProvider: new FixedWeatherProvider(staleAnswer(forecast)),
    });
    await expect(run(LOC)).resolves.toEqual({ forecast, source: 'stale' });
  });

  test('Provider 실패는 그대로 전달된다', async () => {
    const run = makeGetWeatherForecast({
      weatherProvider: new FixedWeatherProvider(down('weather')),
    });
    await expect(run(LOC)).rejects.toBeInstanceOf(ProviderUnavailable);
  });
});

describe('GetAirQuality', () => {
  test('자료가 있으면 준다', async () => {
    const run = makeGetAirQuality({
      airQualityProvider: new FixedAirQualityProvider(airQuality),
    });
    await expect(run(LOC)).resolves.toEqual({ airQuality, source: 'ok' });
  });

  test('캐시가 stale 값을 주면 source가 stale', async () => {
    const run = makeGetAirQuality({
      airQualityProvider: new FixedAirQualityProvider(staleAnswer(airQuality)),
    });
    await expect(run(LOC)).resolves.toEqual({ airQuality, source: 'stale' });
  });

  test('Provider 실패는 그대로 전달된다 (HTTP에서 503)', async () => {
    const run = makeGetAirQuality({
      airQualityProvider: new FixedAirQualityProvider(down('airQuality')),
    });
    await expect(run(LOC)).rejects.toBeInstanceOf(ProviderUnavailable);
  });

  test('자료가 없으면 404 AIRKOREA_API_ERROR', async () => {
    const run = makeGetAirQuality({
      airQualityProvider: new FixedAirQualityProvider(null),
    });
    await expect(run(LOC)).rejects.toMatchObject({
      code: ERROR_CODES.AIRKOREA_API_ERROR,
      statusCode: 404,
    });
  });
});

describe('SearchMedicalFacilities', () => {
  test('조건을 그대로 Provider에 넘긴다', async () => {
    const medicalFacilityProvider = new FixedMedicalFacilityProvider([
      { id: 'A1', name: '테스트병원', hours: [] },
    ]);
    const run = makeSearchMedicalFacilities({ medicalFacilityProvider });
    const result = await run({ sido: '서울특별시', name: undefined });
    expect(result).toEqual({
      facilities: [{ id: 'A1', name: '테스트병원', hours: [] }],
      source: 'ok',
    });
    expect(medicalFacilityProvider.calls).toEqual([{ sido: '서울특별시' }]);
  });

  test('캐시가 stale 값을 주면 source가 stale', async () => {
    const facilities = [{ id: 'A1', name: '테스트병원', hours: [] }];
    const run = makeSearchMedicalFacilities({
      medicalFacilityProvider: new FixedMedicalFacilityProvider(staleAnswer(facilities)),
    });
    await expect(run({ sido: '서울특별시' })).resolves.toEqual({ facilities, source: 'stale' });
  });

  test('Provider 실패는 빈 목록이 아니라 실패로 전달된다 (HTTP에서 503)', async () => {
    const run = makeSearchMedicalFacilities({
      medicalFacilityProvider: new FixedMedicalFacilityProvider(down('medical')),
    });
    await expect(run({ sido: '서울특별시' })).rejects.toBeInstanceOf(ProviderUnavailable);
  });

  test('조건이 없으면 Provider를 부르지 않고 400', async () => {
    const medicalFacilityProvider = new FixedMedicalFacilityProvider([]);
    const run = makeSearchMedicalFacilities({ medicalFacilityProvider });
    await expect(run({})).rejects.toMatchObject({
      code: ERROR_CODES.INVALID_QUERY_PARAMS,
      statusCode: 400,
    });
    expect(medicalFacilityProvider.calls).toEqual([]);
  });
});
