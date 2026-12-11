const { logger } = require('../../utils/logger');
const { success, error } = require('../../utils/response');
const { ServerError, ERROR_CODES } = require('../../utils/error');
const { createSafetyProviders } = require('../../../services/safety-info/providers');
const { makeSearchMedicalFacilities } = require('../../../services/safety-info/application/medical');
const {
  toMedicalQuery,
  toMedicalFacilityResponse,
} = require('../../../services/safety-info/http/legacyFormat');

/**
 * Medical Lambda. Inbound Adapter이자 Composition Root다.
 * 요청 파라미터를 내부 검색 조건으로 바꾸고, 결과를 기존 응답 형식으로 바꾼다.
 */
exports.handler = async (event) => {
  const routeKey = event.routeKey;
  logger.info('Medical domain handler invoked', { routeKey });

  try {
    const query = event.queryStringParameters || {};
    const providers = createSafetyProviders(process.env);

    let result;

    switch (routeKey) {
      case 'GET /medical/search': {
        const facilities = await makeSearchMedicalFacilities(providers)(
          toMedicalQuery(query)
        );
        result = facilities.map(toMedicalFacilityResponse);
        break;
      }

      default:
        logger.warn('Route not found in Medical handler', { routeKey });
        throw new ServerError(ERROR_CODES.RESOURCE_NOT_FOUND, 404);
    }

    return success(result);
  } catch (err) {
    logger.error('Medical handler error', { error: err.message, stack: err.stack, routeKey });
    if (ServerError.isServerError(err)) {
      return error(err);
    }
    return error(new ServerError(ERROR_CODES.UNEXPECTED_ERROR, 500));
  }
};
