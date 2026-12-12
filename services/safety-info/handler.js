/** #116 · P1 2절, PORT_CONTRACTS 1절. */
const { logger } = require('../../src/utils/logger');
const { success, error } = require('../../src/utils/response');
const { ServerError, ERROR_CODES } = require('../../src/utils/error');
const { createSafetyProviders } = require('./providers');
const { makeGetIntegratedWeather } = require('./application/weather');
const {
  withSourceStatus,
  isSourceUnavailable,
  toServiceUnavailable,
} = require('./http/sourceStatus');

exports.handler = async (event) => {
  const { routeKey } = event;
  try {
    if (routeKey !== 'GET /weather') throw new ServerError(ERROR_CODES.RESOURCE_NOT_FOUND, 404);
    const result = await makeGetIntegratedWeather(createSafetyProviders(process.env))(
      event.queryStringParameters || {},
    );
    return withSourceStatus(success(result), result.sources);
  } catch (err) {
    logger.error('Handler error', { error: err.message, stack: err.stack, routeKey });
    if (isSourceUnavailable(err))
      return withSourceStatus(error(toServiceUnavailable(err)), {
        weather: 'unavailable',
        airQuality: 'unavailable',
      });
    return error(
      ServerError.isServerError(err) ? err : new ServerError(ERROR_CODES.UNEXPECTED_ERROR, 500),
    );
  }
};
