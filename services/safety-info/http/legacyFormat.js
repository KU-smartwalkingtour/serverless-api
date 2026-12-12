/**
 * 공개 API 형식 ↔ 내부 모델 (Inbound 쪽 번역).
 *
 * 기존 API는 외부 제공자의 필드 이름(기상청 T1H, 국립중앙의료원 dutyName, 요청 파라미터 Q0 등)을
 * 그대로 노출했다. 응답 형식은 바꾸지 않으므로(CON-2) 여기서 내부 모델을 그 형식으로 다시 쓴다.
 * 제공자를 바꿔도 이 파일은 바뀌지 않는다. 공개 API 계약이기 때문이다.
 */

/** ForecastSlot 필드 → GET /weather/summary 응답 키 */
const FORECAST_KEYS = {
  lightning: 'LGT',
  precipitationType: 'PTY',
  precipitation: 'RN1',
  skyCondition: 'SKY',
  temperature: 'T1H',
  humidity: 'REH',
  windEastward: 'UUU',
  windNorthward: 'VVV',
  windDirection: 'VEC',
  windSpeed: 'WSD',
};

/** @param {import('../ports').ForecastSlot[]} forecast */
const toForecastResponse = (forecast) =>
  forecast.map((slot) => {
    const out = { fcstTime: slot.time };
    for (const [field, key] of Object.entries(FORECAST_KEYS)) {
      if (slot[field] !== undefined) out[key] = slot[field];
    }
    return out;
  });

/** @param {import('../ports').AirQuality} aq GET /weather/airquality 응답 */
const toAirQualityResponse = (aq) => ({
  dataTime: aq.observedAt,
  pm10Value: aq.pm10,
  pm25Value: aq.pm25,
  o3Value: aq.o3,
  no2Value: aq.no2,
  coValue: aq.co,
  so2Value: aq.so2,
  khaiGrade: aq.grade,
  khaiValue: aq.index,
  source: aq.source,
});

/** GET /medical/search 요청 파라미터 → 내부 검색 조건. 목록 밖 파라미터는 버린다. */
const MEDICAL_PARAMS = {
  Q0: 'sido',
  Q1: 'sigungu',
  QZ: 'facilityType',
  QD: 'department',
  QT: 'dayOfWeek',
  QN: 'name',
  ORD: 'order',
  pageNo: 'pageNo',
  numOfRows: 'numOfRows',
};

/** @returns {import('../ports').MedicalFacilityQuery} */
const toMedicalQuery = (params = {}) => {
  const query = {};
  for (const [param, field] of Object.entries(MEDICAL_PARAMS)) {
    if (params[param] !== undefined) query[field] = params[param];
  }
  return query;
};

/** MedicalFacility 필드 → GET /medical/search 응답 키 */
const MEDICAL_KEYS = {
  address: 'dutyAddr',
  typeCode: 'dutyDiv',
  typeName: 'dutyDivNam',
  emergencyClassCode: 'dutyEmcls',
  emergencyClassName: 'dutyEmclsName',
  emergencyRoom: 'dutyEryn',
  note: 'dutyEtc',
  description: 'dutyInf',
  mapHint: 'dutyMapimg',
  name: 'dutyName',
  phone: 'dutyTel1',
  emergencyPhone: 'dutyTel3',
  id: 'hpid',
  postCode1: 'postCdn1',
  postCode2: 'postCdn2',
  rowNumber: 'rnum',
  lat: 'wgs84Lat',
  lon: 'wgs84Lon',
};

/** @param {import('../ports').MedicalFacility} f */
const toMedicalFacilityResponse = (f) => {
  const out = {};
  for (const [field, key] of Object.entries(MEDICAL_KEYS)) {
    if (f[field] !== undefined) out[key] = f[field];
  }
  for (const h of f.hours || []) {
    if (h.closesAt !== undefined) out[`dutyTime${h.day}c`] = h.closesAt;
    if (h.opensAt !== undefined) out[`dutyTime${h.day}s`] = h.opensAt;
  }
  return out;
};

module.exports = {
  toForecastResponse,
  toAirQualityResponse,
  toMedicalQuery,
  toMedicalFacilityResponse,
  FORECAST_KEYS,
  MEDICAL_PARAMS,
  MEDICAL_KEYS,
};
