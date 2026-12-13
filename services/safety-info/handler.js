/**
 * SafetyInfo 도메인 Lambda (4개 Route). #52 · D1: 기존 Weather·Medical Lambda의 라우팅·오류 처리·응답 형식을
 * 그대로 옮긴 Inbound Adapter이자 Composition Root다. Provider 어댑터를 조립해 유스케이스에 넣고,
 * 결과를 기존 응답 형식으로 바꾼다. 출처별 상태는 본문(객체 응답)과 X-Source-Status 헤더로 알린다(#64, D16).
 * 외부도 stale 캐시도 없으면 빈 결과 대신 503을 준다.
 */
const { logger } = require('../../src/utils/logger');
const { success, error } = require('../../src/utils/response');
const { ServerError, ERROR_CODES } = require('../../src/utils/error');
const { createSafetyProviders } = require('./providers');
const {
  makeGetIntegratedWeather,
  makeGetWeatherForecast,
  makeGetAirQuality,
} = require('./application/weather');
const { makeSearchMedicalFacilities } = require('./application/medical');
const {
  toForecastResponse,
  toAirQualityResponse,
  toMedicalQuery,
  toMedicalFacilityResponse,
} = require('./http/legacyFormat');
const {
  withSourceStatus,
  isSourceUnavailable,
  toServiceUnavailable,
} = require('./http/sourceStatus');

/** Route마다 쓰는 출처. 외부 정보를 얻지 못해 503이 될 때 모두 unavailable로 알린다. */
const ROUTE_SOURCES = {
  'GET /weather': ['weather', 'airQuality'],
  'GET /weather/summary': ['weather'],
  'GET /weather/airquality': ['airQuality'],
  'GET /medical/search': ['medical'],
};

const allUnavailable = (routeKey) =>
  Object.fromEntries((ROUTE_SOURCES[routeKey] || []).map((name) => [name, 'unavailable']));

exports.handler = async (event) => {
  const routeKey = event.routeKey;
  logger.info('SafetyInfo domain handler invoked', { routeKey });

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

      case 'GET /medical/search': {
        const { facilities, source } = await makeSearchMedicalFacilities(providers)(
          toMedicalQuery(query),
        );
        // 본문이 배열이라 sources는 헤더로만 알린다(CON-2)
        result = facilities.map(toMedicalFacilityResponse);
        sources = { medical: source };
        break;
      }

      default:
        logger.warn('Route not found in SafetyInfo handler', { routeKey });
        throw new ServerError(ERROR_CODES.RESOURCE_NOT_FOUND, 404);
    }

    return withSourceStatus(success(result), sources);
  } catch (err) {
    logger.error('SafetyInfo handler error', { error: err.message, stack: err.stack, routeKey });
    if (isSourceUnavailable(err)) {
      return withSourceStatus(error(toServiceUnavailable(err)), allUnavailable(routeKey));
    }
    if (ServerError.isServerError(err)) {
      return error(err);
    }
    return error(new ServerError(ERROR_CODES.UNEXPECTED_ERROR, 500));
  }
};
