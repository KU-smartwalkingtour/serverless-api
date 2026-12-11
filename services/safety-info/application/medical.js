const { logger } = require('../../../src/utils/logger');
const { ServerError, ERROR_CODES } = require('../../../src/utils/error');
const { callSource } = require('./sourceStatus');

/**
 * 의료시설 검색 유스케이스. MedicalFacilityProvider 포트에만 의존한다.
 * 기존 src/services/medicalService.js를 옮겼다.
 *
 * 단일 출처라서 외부도 stale 캐시도 없으면 ProviderUnavailable을 그대로 던진다. HTTP에서는 503이다.
 * 빈 목록을 성공으로 주지 않는다("근처 병원 없음"으로 오해될 수 있음, D16). 빈 목록은 외부가 정상으로
 * "결과 없음"이라고 답한 경우뿐이다.
 *
 * @param {{ medicalFacilityProvider: import('../ports').MedicalFacilityProvider }} ports
 * @returns {(query: import('../ports').MedicalFacilityQuery) =>
 *   Promise<{ facilities: import('../ports').MedicalFacility[], source: 'ok'|'stale' }>}
 */
const makeSearchMedicalFacilities =
  ({ medicalFacilityProvider }) =>
  async (query) => {
    const conditions = Object.fromEntries(Object.entries(query).filter(([, v]) => v !== undefined));
    if (Object.keys(conditions).length === 0) {
      throw new ServerError(
        ERROR_CODES.INVALID_QUERY_PARAMS,
        400,
        '하나 이상의 검색 조건이 필요합니다.',
      );
    }

    logger.info('Medical search request', { query: conditions });
    const { value, status } = await callSource((options) =>
      medicalFacilityProvider.search(conditions, options),
    );
    return { facilities: value, source: status };
  };

module.exports = { makeSearchMedicalFacilities };
