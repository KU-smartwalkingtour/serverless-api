const { logger } = require('../../../src/utils/logger');
const { ServerError, ERROR_CODES } = require('../../../src/utils/error');

/**
 * 의료시설 검색 유스케이스. MedicalFacilityProvider 포트에만 의존한다.
 * 기존 src/services/medicalService.js를 옮겼다.
 *
 * @param {{ medicalFacilityProvider: import('../ports').MedicalFacilityProvider }} ports
 * @returns {(query: import('../ports').MedicalFacilityQuery) => Promise<import('../ports').MedicalFacility[]>}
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
    return medicalFacilityProvider.search(conditions);
  };

module.exports = { makeSearchMedicalFacilities };
