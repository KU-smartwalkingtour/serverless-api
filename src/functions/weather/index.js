const { logger } = require('../../utils/logger');
const { success, error } = require('../../utils/response');
const { ServerError, ERROR_CODES } = require('../../utils/error');
const { createSafetyProviders } = require('../../../services/safety-info/providers');
const {
  makeGetIntegratedWeather,
  makeGetWeatherForecast,
  makeGetAirQuality,
} = require('../../../services/safety-info/application/weather');
const {
  toForecastResponse,
  toAirQualityResponse,
} = require('../../../services/safety-info/http/legacyFormat');
const {
  withSourceStatus,
  isSourceUnavailable,
  toServiceUnavailable,
} = require('../../../services/safety-info/http/sourceStatus');

/** Route마다 쓰는 출처. 외부 정보를 얻지 못해 503이 될 때 모두 unavailable로 알린다. */
const ROUTE_SOURCES = {
  'GET /weather': ['weather', 'airQuality'],
  'GET /weather/summary': ['weather'],
  'GET /weather/airquality': ['airQuality'],
};

const allUnavailable = (routeKey) =>
  Object.fromEntries((ROUTE_SOURCES[routeKey] || []).map((name) => [name, 'unavailable']));

/**
 * Weather Lambda. Inbound Adapter이자 Composition Root다.
 * Provider 어댑터를 조립해 유스케이스에 넣고, 결과를 기존 응답 형식으로 바꾼다.
 * 출처별 상태는 본문(객체 응답)과 X-Source-Status 헤더로 알린다(#64, D16).
 */
exports.handler = async (event) => {
  const routeKey = event.routeKey;
  logger.info('Weather domain handler invoked', { routeKey });

  try {
    const query = event.queryStringParameters || {};
    const providers = createSafetyProviders(process.env);

    let result;
    let sources;

    switch (routeKey) {
      case 'GET /weather': {
        result = await makeGetIntegratedWeather(providers)(query);
        sources = result.sources;
        break;
      }

      case 'GET /weather/summary': {
        const { forecast, source } = await makeGetWeatherForecast(providers)(query);
        // 본문이 배열이라 sources는 헤더로만 알린다(CON-2)
        result = toForecastResponse(forecast);
        sources = { weather: source };
        break;
      }

      case 'GET /weather/airquality': {
        const { airQuality, source } = await makeGetAirQuality(providers)(query);
        sources = { airQuality: source };
        result = { ...toAirQualityResponse(airQuality), sources };
        break;
      }

      default:
        logger.warn('Route not found in Weather handler', { routeKey });
        throw new ServerError(ERROR_CODES.RESOURCE_NOT_FOUND, 404);
    }

    return withSourceStatus(success(result), sources);
  } catch (err) {
    logger.error('Weather handler error', { error: err.message, stack: err.stack, routeKey });
    if (isSourceUnavailable(err)) {
      return withSourceStatus(error(toServiceUnavailable(err)), allUnavailable(routeKey));
    }
    if (ServerError.isServerError(err)) {
      return error(err);
    }
    return error(new ServerError(ERROR_CODES.UNEXPECTED_ERROR, 500));
  }
};
