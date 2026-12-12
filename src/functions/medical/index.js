const { logger } = require('../../utils/logger');
const { success, error } = require('../../utils/response');
const { ServerError, ERROR_CODES } = require('../../utils/error');
const { createSafetyProviders } = require('../../../services/safety-info/providers');
const { makeSearchMedicalFacilities } = require('../../../services/safety-info/application/medical');
const {
  toMedicalQuery,
  toMedicalFacilityResponse,
} = require('../../../services/safety-info/http/legacyFormat');
const {
  withSourceStatus,
  isSourceUnavailable,
  toServiceUnavailable,
} = require('../../../services/safety-info/http/sourceStatus');

/**
 * Medical Lambda. Inbound Adapter이자 Composition Root다.
 * 요청 파라미터를 내부 검색 조건으로 바꾸고, 결과를 기존 응답 형식으로 바꾼다.
 * 본문이 배열이라 출처 상태는 X-Source-Status 헤더로만 알린다(#64, D16, CON-2).
 * 외부도 stale 캐시도 없으면 빈 목록 대신 503을 준다.
 */
exports.handler = async (event) => {
  const routeKey = event.routeKey;
  logger.info('Medical domain handler invoked', { routeKey });

  try {
    const query = event.queryStringParameters || {};
    const providers = createSafetyProviders(process.env);

    let result;
    let sources;

    switch (routeKey) {
      case 'GET /medical/search': {
        const { facilities, source } = await makeSearchMedicalFacilities(providers)(
          toMedicalQuery(query)
        );
        result = facilities.map(toMedicalFacilityResponse);
        sources = { medical: source };
        break;
      }

      default:
        logger.warn('Route not found in Medical handler', { routeKey });
        throw new ServerError(ERROR_CODES.RESOURCE_NOT_FOUND, 404);
    }

    return withSourceStatus(success(result), sources);
  } catch (err) {
    logger.error('Medical handler error', { error: err.message, stack: err.stack, routeKey });
    if (isSourceUnavailable(err)) {
      return withSourceStatus(error(toServiceUnavailable(err)), { medical: 'unavailable' });
    }
    if (ServerError.isServerError(err)) {
      return error(err);
    }
    return error(new ServerError(ERROR_CODES.UNEXPECTED_ERROR, 500));
  }
};
