const axios = require('axios');
const { ERROR_CODES } = require('../../../../src/utils/error');
const { logger } = require('../../../../src/utils/logger');
const { ProviderUnavailable } = require('../../ports/ProviderUnavailable');
const { requestConfig } = require('../requestOptions');

/**
 * 국립중앙의료원 병·의원 목록정보 어댑터 (MedicalFacilityProvider).
 * 내부 검색 조건을 NMC 파라미터(Q0 등)로, NMC 항목(dutyName 등)을 MedicalFacility로 번역한다.
 * 기존 src/utils/medical.js의 searchFacilities를 옮겼다.
 */

const OPERATION = '/getHsptlMdcncListInfoInqire';
const DEFAULT_NUM_ROWS = 10;

/** 내부 검색 조건 → NMC 요청 파라미터. 이 목록에 없는 값은 보내지 않는다. */
const QUERY_TO_PARAM = {
  sido: 'Q0',
  sigungu: 'Q1',
  facilityType: 'QZ',
  department: 'QD',
  dayOfWeek: 'QT',
  name: 'QN',
  order: 'ORD',
  pageNo: 'pageNo',
  numOfRows: 'numOfRows',
};

/** NMC 항목 필드 → MedicalFacility 필드 (진료 시간 dutyTime*는 hours로 따로 번역) */
const ITEM_TO_FIELD = {
  hpid: 'id',
  dutyName: 'name',
  dutyAddr: 'address',
  dutyTel1: 'phone',
  dutyTel3: 'emergencyPhone',
  dutyDiv: 'typeCode',
  dutyDivNam: 'typeName',
  dutyEmcls: 'emergencyClassCode',
  dutyEmclsName: 'emergencyClassName',
  dutyEryn: 'emergencyRoom',
  dutyEtc: 'note',
  dutyInf: 'description',
  dutyMapimg: 'mapHint',
  postCdn1: 'postCode1',
  postCdn2: 'postCode2',
  wgs84Lat: 'lat',
  wgs84Lon: 'lon',
  rnum: 'rowNumber',
};

const DAYS = [1, 2, 3, 4, 5, 6, 7, 8];

const toParams = (query, serviceKey) => {
  const params = { ServiceKey: serviceKey };
  for (const [field, param] of Object.entries(QUERY_TO_PARAM)) {
    if (query[field] !== undefined) params[param] = query[field];
  }
  if (!params.pageNo) params.pageNo = 1;
  if (!params.numOfRows) params.numOfRows = DEFAULT_NUM_ROWS;
  return params;
};

/** @returns {import('../../ports').MedicalFacility} */
const toMedicalFacility = (item) => {
  const facility = {};
  for (const [key, field] of Object.entries(ITEM_TO_FIELD)) {
    if (item[key] !== undefined) facility[field] = item[key];
  }
  facility.hours = DAYS.filter(
    (d) => item[`dutyTime${d}s`] !== undefined || item[`dutyTime${d}c`] !== undefined,
  ).map((day) => {
    const h = { day };
    if (item[`dutyTime${day}s`] !== undefined) h.opensAt = item[`dutyTime${day}s`];
    if (item[`dutyTime${day}c`] !== undefined) h.closesAt = item[`dutyTime${day}c`];
    return h;
  });
  return facility;
};

const unavailable = (cause, reason) =>
  // 응답 본문의 오류 코드는 기존과 같은 UNEXPECTED_ERROR다. HTTP 경계에서 503으로 나간다(#64).
  new ProviderUnavailable('medical', {
    code: ERROR_CODES.UNEXPECTED_ERROR,
    statusCode: 500,
    cause,
    reason,
  });

class NmcAdapter {
  /**
   * @param {{ endpoint?: string, serviceKey?: string, http?: { get: Function } }} options
   */
  constructor({ endpoint, serviceKey, http = axios } = {}) {
    this.endpoint = endpoint;
    this.serviceKey = serviceKey;
    this.http = http;
  }

  /**
   * @param {import('../../ports').MedicalFacilityQuery} query
   * @param {import('../../ports').ProviderCallOptions} [options]
   * @returns {Promise<import('../../ports').MedicalFacility[]>}
   */
  async search(query, options = {}) {
    if (!this.endpoint || !this.serviceKey) {
      logger.error(
        'Medical API error: NMC_HOSPITAL_ENDPOINT and NMC_HOSPITAL_KEY must be configured',
      );
      throw unavailable(undefined, 'config');
    }

    const params = toParams(query, this.serviceKey);
    const url = this.endpoint.replace(/\/+$/, '') + OPERATION;
    logger.info('API request info', {
      fullUrl: url,
      params: JSON.stringify({
        ...params,
        ServiceKey: `${String(params.ServiceKey).slice(0, 10)}...`,
      }),
    });

    const config = requestConfig('medical', params, options);
    let result;
    try {
      result = (await this.http.get(url, config)).data;
    } catch (error) {
      if (error.response) {
        logger.error('NMC API HTTP error', {
          status: error.response.status,
          data: error.response.data,
        });
      } else {
        logger.error(`Medical API error: ${error.message}`);
      }
      throw unavailable(error);
    }

    if (result === null || result === undefined) {
      logger.error('Medical API error: empty response body');
      throw unavailable();
    }

    const header = result.response?.header;
    if (header?.resultCode !== '00') {
      // 오류 응답을 빈 목록으로 주면 "근처 병원 없음"으로 오해된다(D16). 실패로 바꿔 stale 또는 503이 되게 한다.
      logger.warn('NMC API returned error', {
        code: header?.resultCode,
        msg: header?.resultMsg,
      });
      throw unavailable();
    }

    const items = result.response?.body?.items?.item;
    if (!items) {
      logger.info('No medical facilities found for search criteria');
      return [];
    }
    return (Array.isArray(items) ? items : [items]).map(toMedicalFacility);
  }
}

module.exports = {
  NmcAdapter,
  toParams,
  toMedicalFacility,
  QUERY_TO_PARAM,
  ITEM_TO_FIELD,
};
