const { logger } = require('../../../src/utils/logger');
const { ServerError, ERROR_CODES } = require('../../../src/utils/error');
const { airQualityMessage } = require('../domain/airQualityMessage');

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
 * GET /weather: 날씨와 대기질을 함께 조회한다. 한쪽이 실패해도 나머지를 준다.
 * @param {{ weatherProvider: import('../ports').WeatherProvider,
 *           airQualityProvider: import('../ports').AirQualityProvider }} ports
 */
const makeGetIntegratedWeather =
  ({ weatherProvider, airQualityProvider }) =>
  async (query) => {
    const location = requireLocation(query);
    const { lon, lat } = location;
    logger.info(`Integrated weather request: lat=${lat}, lon=${lon}`);

    const [weather, airQuality] = await Promise.allSettled([
      weatherProvider.getForecast(location),
      airQualityProvider.getCurrent(location),
    ]);

    const response = {
      weather: weather.status === 'fulfilled' ? toWeatherSummary(weather.value) : null,
      airQuality: airQuality.status === 'fulfilled' ? toAirQualitySummary(airQuality.value) : null,
    };

    if (weather.status === 'rejected') {
      logger.warn('Weather fetch failed', {
        lat,
        lon,
        error: weather.reason?.message,
      });
    }
    if (airQuality.status === 'rejected') {
      logger.warn('Air quality fetch failed', {
        lat,
        lon,
        error: airQuality.reason?.message,
      });
    }
    if (weather.status === 'rejected' && airQuality.status === 'rejected') {
      logger.error('Both weather and air quality fetch failed', { lat, lon });
      throw new ServerError(ERROR_CODES.WEATHER_API_ERROR, 500);
    }

    return response;
  };

/**
 * GET /weather/summary: 시각별 예보
 * @returns {(query: object) => Promise<import('../ports').ForecastSlot[]>}
 */
const makeGetWeatherForecast =
  ({ weatherProvider }) =>
  async (query) =>
    weatherProvider.getForecast(requireLocation(query));

/**
 * GET /weather/airquality: 현재 대기질. 자료가 없으면 404
 * @returns {(query: object) => Promise<import('../ports').AirQuality>}
 */
const makeGetAirQuality =
  ({ airQualityProvider }) =>
  async (query) => {
    const airQuality = await airQualityProvider.getCurrent(requireLocation(query));
    if (airQuality === null) {
      throw new ServerError(ERROR_CODES.AIRKOREA_API_ERROR, 404);
    }
    return airQuality;
  };

module.exports = {
  makeGetIntegratedWeather,
  makeGetWeatherForecast,
  makeGetAirQuality,
};
