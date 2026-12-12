const { ServerError } = require('../../../src/utils/error');
const { ProviderUnavailable } = require('../ports/ProviderUnavailable');

/**
 * 출처별 상태의 HTTP 표현 (#64, D16, P4 2.3절)
 *
 * - 본문이 객체인 응답(GET /weather, GET /weather/airquality)은 본문에 sources를 더한다.
 * - 본문이 배열인 응답(GET /weather/summary, GET /medical/search)은 본문을 바꾸면 응답 형식이 깨지므로(CON-2)
 *   헤더로만 알린다. 모든 safety-info 응답에 같은 헤더를 붙인다.
 *     X-Source-Status: weather=ok, airQuality=stale
 * - 외부도 stale 캐시도 없어 실패하면(ProviderUnavailable) 503으로 응답한다. 본문의 오류 코드와 메시지는 기존과 같다.
 *   설정 누락(reason 'config')은 외부 장애가 아니라 서버 설정 문제라서 기존 상태 코드(500)를 그대로 쓴다.
 */
const SOURCE_STATUS_HEADER = 'X-Source-Status';

/** @param {Record<string, string>} sources 예: { weather: 'ok', airQuality: 'stale' } */
const formatSourceStatus = (sources) =>
  Object.entries(sources)
    .map(([name, status]) => `${name}=${status}`)
    .join(', ');

/**
 * Lambda 응답에 출처 상태 헤더를 붙인다.
 * @param {{ statusCode: number, headers: object, body: string }} response
 * @param {Record<string, string>} sources
 */
const withSourceStatus = (response, sources) => ({
  ...response,
  headers: { ...response.headers, [SOURCE_STATUS_HEADER]: formatSourceStatus(sources) },
});

/** 외부 정보를 얻지 못한 실패인지(503 대상). 설정 누락은 아니다. */
const isSourceUnavailable = (err) => ProviderUnavailable.is(err) && err.reason !== 'config';

/**
 * 외부 정보를 얻지 못한 실패를 503 응답용 오류로 바꾼다. 다른 오류는 그대로 둔다.
 * @param {Error} err
 * @returns {Error}
 */
const toServiceUnavailable = (err) => {
  if (!isSourceUnavailable(err)) return err;
  const converted = new ServerError(err.code, 503, err.details);
  converted.timestamp = err.timestamp;
  return converted;
};

module.exports = {
  SOURCE_STATUS_HEADER,
  formatSourceStatus,
  withSourceStatus,
  isSourceUnavailable,
  toServiceUnavailable,
};
