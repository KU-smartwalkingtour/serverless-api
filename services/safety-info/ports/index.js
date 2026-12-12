/**
 * safety-info의 Outbound Port (D14, QR1.2).
 *
 * 유스케이스는 아래 내부 모델만 안다. 기상청 카테고리 코드(T1H 등), Open-Meteo 필드,
 * 국립중앙의료원 필드(dutyName 등)는 어댑터 밖으로 나오지 않는다.
 * 모든 구현(어댑터, 메모리 구현, #63의 래퍼)은 같은 계약을 지킨다:
 * 내부 모델을 반환하고, 실패는 ProviderUnavailable로만 던진다.
 *
 * 외부 API 어댑터는 safety-info만 쓰므로 data-access Layer가 아니라 이 함수 번들에 둔다(보고서 9.1).
 */

/**
 * @typedef {Object} Location
 * @property {string|number} lon WGS84 경도
 * @property {string|number} lat WGS84 위도
 */

/**
 * 모든 Provider 메서드의 두 번째 인자(선택). 래퍼가 채워 넘긴다.
 * 어댑터는 외부 호출의 timeout을 deadlineAt까지 남은 시간으로 정하고, signal이 끊기면 호출을 멈춘다.
 * @typedef {Object} ProviderCallOptions
 * @property {number} [deadlineAt] 요청 기한 (epoch ms)
 * @property {AbortSignal} [signal]
 * @property {(info: { provider: string, expiresAt: string, reason: string }) => void} [onStale]
 *   캐시 래퍼가 외부 실패 대신 stale 값을 줄 때 부른다(#64, D16). 반환값은 그대로 내부 모델이다.
 */

/**
 * 한 시각의 초단기 예보. 값은 제공자가 준 문자열 그대로다. 제공자가 주지 않은 항목은 없다(undefined).
 * @typedef {Object} ForecastSlot
 * @property {string} time               예보 시각 HHmm
 * @property {string} [temperature]      기온 °C
 * @property {string} [humidity]         습도 %
 * @property {string} [precipitation]    1시간 강수량
 * @property {string} [precipitationType] 강수 형태 코드 (0 없음, 1 비, 2 비/눈, 3 눈, 5 빗방울, 6 빗방울눈날림, 7 눈날림)
 * @property {string} [skyCondition]     하늘 상태 코드 (1 맑음, 3 구름많음, 4 흐림)
 * @property {string} [lightning]        낙뢰 kA
 * @property {string} [windSpeed]        풍속 m/s
 * @property {string} [windDirection]    풍향 deg
 * @property {string} [windEastward]     동서 바람 성분 m/s
 * @property {string} [windNorthward]    남북 바람 성분 m/s
 */

/**
 * @typedef {Object} WeatherProvider
 * @property {(location: Location) => Promise<ForecastSlot[]>} getForecast 시각 오름차순
 */

/**
 * 현재 대기질. 가스 농도는 ppm, 먼지는 μg/m³.
 * @typedef {Object} AirQuality
 * @property {string} observedAt
 * @property {number|null} pm10
 * @property {number|null} pm25
 * @property {number|null} o3
 * @property {number|null} no2
 * @property {number|null} co
 * @property {number|null} so2
 * @property {number|null} grade   제공자가 준 등급
 * @property {number|null} index   통합 지수 (없으면 null)
 * @property {string} source       제공자 표시
 */

/**
 * @typedef {Object} AirQualityProvider
 * @property {(location: Location) => Promise<AirQuality|null>} getCurrent 자료가 없으면 null
 */

/**
 * 의료시설 검색 조건. 정의되지 않은 항목은 조건에서 뺀다.
 * @typedef {Object} MedicalFacilityQuery
 * @property {string} [sido]         시도
 * @property {string} [sigungu]      시군구
 * @property {string} [facilityType] 기관 구분 코드
 * @property {string} [department]   진료 과목 코드
 * @property {string} [dayOfWeek]    진료 요일 (1 월 ~ 7 일, 8 공휴일)
 * @property {string} [name]         기관명
 * @property {string} [order]        정렬 순서
 * @property {string|number} [pageNo]
 * @property {string|number} [numOfRows]
 */

/**
 * @typedef {Object} OpeningHours
 * @property {number} day 1 월 ~ 7 일, 8 공휴일
 * @property {string|number} [opensAt]  HHmm
 * @property {string|number} [closesAt] HHmm
 */

/**
 * 의료시설. 값은 제공자가 준 타입 그대로다. 제공자가 주지 않은 항목은 없다(undefined).
 * @typedef {Object} MedicalFacility
 * @property {string} [id]
 * @property {string} [name]
 * @property {string} [address]
 * @property {string} [phone]
 * @property {string} [emergencyPhone]
 * @property {string} [typeCode]
 * @property {string} [typeName]
 * @property {string} [emergencyClassCode]
 * @property {string} [emergencyClassName]
 * @property {string|number} [emergencyRoom]
 * @property {string} [note]
 * @property {string} [description]
 * @property {string} [mapHint]
 * @property {string|number} [postCode1]
 * @property {string|number} [postCode2]
 * @property {number} [lat]
 * @property {number} [lon]
 * @property {number} [rowNumber]
 * @property {OpeningHours[]} hours
 */

/**
 * @typedef {Object} MedicalFacilityProvider
 * @property {(query: MedicalFacilityQuery) => Promise<MedicalFacility[]>} search
 */

/** 포트별 메서드 목록. 조립할 때 구현이 계약을 갖췄는지 확인한다. */
const PORTS = {
  WeatherProvider: ['getForecast'],
  AirQualityProvider: ['getCurrent'],
  MedicalFacilityProvider: ['search'],
};

/**
 * @template T
 * @param {keyof typeof PORTS} portName
 * @param {T} impl
 * @returns {T}
 */
const assertImplements = (portName, impl) => {
  const missing = PORTS[portName].filter((m) => !impl || typeof impl[m] !== 'function');
  if (missing.length > 0) {
    throw new TypeError(`${portName} 구현에 ${missing.join(', ')}가 없다`);
  }
  return impl;
};

module.exports = { PORTS, assertImplements };
