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

/**
 * Weather Lambda. Inbound Adapter이자 Composition Root다.
 * Provider 어댑터를 조립해 유스케이스에 넣고, 결과를 기존 응답 형식으로 바꾼다.
 */
exports.handler = async (event) => {
  const routeKey = event.routeKey;
  logger.info('Weather domain handler invoked', { routeKey });

  try {
    const query = event.queryStringParameters || {};
    const providers = createSafetyProviders(process.env);

    let result;

    switch (routeKey) {
      case 'GET /weather':
        result = await makeGetIntegratedWeather(providers)(query);
        break;

      case 'GET /weather/summary':
        result = toForecastResponse(await makeGetWeatherForecast(providers)(query));
        break;

      case 'GET /weather/airquality':
        result = toAirQualityResponse(await makeGetAirQuality(providers)(query));
        break;

      default:
        logger.warn('Route not found in Weather handler', { routeKey });
        throw new ServerError(ERROR_CODES.RESOURCE_NOT_FOUND, 404);
    }

    return success(result);
  } catch (err) {
    logger.error('Weather handler error', { error: err.message, stack: err.stack, routeKey });
    if (ServerError.isServerError(err)) {
      return error(err);
    }
    return error(new ServerError(ERROR_CODES.UNEXPECTED_ERROR, 500));
  }
};
