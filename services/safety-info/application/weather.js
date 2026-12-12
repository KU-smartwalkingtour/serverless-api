const { logger } = require('../../../src/utils/logger');
const { ServerError, ERROR_CODES } = require('../../../src/utils/error');
const { airQualityMessage } = require('../domain/airQualityMessage');
const { ProviderUnavailable } = require('../ports/ProviderUnavailable');
const { SOURCE_STATUS, callSource, settleSource } = require('./sourceStatus');

/**
 * 날씨·대기질 유스케이스. Provider 포트에만 의존한다(DIP). axios, 외부 응답 형식, API 키를 모른다.
 * 기존 src/services/weatherService.js를 옮겼다.
 */

const requireLocation = ({ lon, lat }) => {
  if (!lon || !lat) {
    throw new ServerError(ERROR_CODES.INVALID_QUERY_PARAMS, 400);
  }
  return { lon, lat };
};

/** @param {import('../ports').ForecastSlot[]} forecast */
const toWeatherSummary = (forecast) => {
  if (!forecast || forecast.length === 0) return null;
  const now = forecast[0];
  return {
    temperature: now.temperature || null,
    humidity: now.humidity || null,
    windSpeed: now.windSpeed || null,
    precipitation: now.precipitation || null,
    skyCondition: now.skyCondition || null,
    precipitationType: now.precipitationType || null,
  };
};

/** @param {import('../ports').AirQuality|null} airQuality */
const toAirQualitySummary = (airQuality) => {
  if (!airQuality) return null;
  return {
    message: airQualityMessage(airQuality.grade),
    pm10: airQuality.pm10 || null,
    pm25: airQuality.pm25 || null,
    grade: airQuality.grade || null,
  };
};

/**
 * GET /weather: 날씨와 대기질을 함께 조회한다. 한쪽이 실패해도 나머지를 준다(D16).
 * 기존 필드(weather, airQuality)는 그대로 두고 출처별 상태 sources만 더한다(CON-2).
 * 둘 다 얻지 못하면 ProviderUnavailable(WEATHER_API_ERROR)을 던진다. HTTP에서는 503이다.
 * @param {{ weatherProvider: import('../ports').WeatherProvider,
 *           airQualityProvider: import('../ports').AirQualityProvider }} ports
 */
const makeGetIntegratedWeather =
  ({ weatherProvider, airQualityProvider }) =>
  async (query) => {
    const location = requireLocation(query);
    const { lon, lat } = location;
    logger.info(`Integrated weather request: lat=${lat}, lon=${lon}`);

    const [weather, airQuality] = await Promise.all([
      settleSource((options) => weatherProvider.getForecast(location, options)),
      settleSource((options) => airQualityProvider.getCurrent(location, options)),
    ]);

    const weatherSummary = toWeatherSummary(weather.value);
    const airQualitySummary = toAirQualitySummary(airQuality.value);
    // 값이 null이면(실패 또는 자료 없음) 그 정보는 빠진 것이므로 unavailable로 알린다
    const statusOf = (summary, { status }) =>
      summary === null ? SOURCE_STATUS.UNAVAILABLE : status;
    const response = {
      weather: weatherSummary,
      airQuality: airQualitySummary,
      sources: {
        weather: statusOf(weatherSummary, weather),
        airQuality: statusOf(airQualitySummary, airQuality),
      },
    };

    if (weather.error) {
      logger.warn('Weather fetch failed', { lat, lon, error: weather.error.message });
    }
    if (airQuality.error) {
      logger.warn('Air quality fetch failed', { lat, lon, error: airQuality.error.message });
    }
    if (weather.error && airQuality.error) {
      logger.error('Both weather and air quality fetch failed', { lat, lon });
      throw ProviderUnavailable.of('weather', 'upstream');
    }

    return response;
  };

/**
 * GET /weather/summary: 시각별 예보. 외부가 실패하면 stale 캐시, 그것도 없으면 ProviderUnavailable
 * @returns {(query: object) => Promise<{ forecast: import('../ports').ForecastSlot[], source: 'ok'|'stale' }>}
 */
const makeGetWeatherForecast =
  ({ weatherProvider }) =>
  async (query) => {
    const location = requireLocation(query);
    const { value, status } = await callSource((options) =>
      weatherProvider.getForecast(location, options),
    );
    return { forecast: value, source: status };
  };

/**
 * GET /weather/airquality: 현재 대기질. 자료가 없으면 404, 외부 실패는 stale 또는 ProviderUnavailable
 * @returns {(query: object) => Promise<{ airQuality: import('../ports').AirQuality, source: 'ok'|'stale' }>}
 */
const makeGetAirQuality =
  ({ airQualityProvider }) =>
  async (query) => {
    const location = requireLocation(query);
    const { value, status } = await callSource((options) =>
      airQualityProvider.getCurrent(location, options),
    );
    if (value === null) {
      throw new ServerError(ERROR_CODES.AIRKOREA_API_ERROR, 404);
    }
    return { airQuality: value, source: status };
  };

module.exports = {
  makeGetIntegratedWeather,
  makeGetWeatherForecast,
  makeGetAirQuality,
};
