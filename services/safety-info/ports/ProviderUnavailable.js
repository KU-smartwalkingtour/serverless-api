const { ServerError, ERROR_CODES } = require('../../../src/utils/error');

/**
 * Provider 포트가 정한 유일한 실패 타입. 어댑터와 래퍼는 외부 오류(HTTP 오류, 네트워크 오류,
 * 응답 형식 오류, 설정 누락, 기한 초과, 차단)를 모두 이 타입으로 바꿔 던진다(P4 1절, LSP).
 *
 * ServerError를 상속하고 기존 코드가 쓰던 오류 코드와 상태 코드를 싣는다. HTTP 경계(handler)는
 * 이 타입을 보고 상태 코드만 503으로 바꿔 응답한다(#64, D16). 응답 본문의 오류 코드는 그대로다.
 *
 * - reason: 'upstream'(외부 오류) | 'timeout'(기한 초과) | 'circuit_open'(차단 중) | 'config'(설정 누락)
 * - transient: 다시 시도하면 나을 수 있는 오류인지(5xx, 네트워크 오류). 재시도 래퍼가 본다.
 */

/** 래퍼가 만든 실패(기한 초과, 차단)에 실을 기존 오류 코드. 각 Route가 이미 쓰던 코드다. */
const LEGACY_ERRORS = {
  weather: { code: ERROR_CODES.WEATHER_API_ERROR, statusCode: 500 },
  airQuality: { code: ERROR_CODES.AIRKOREA_API_ERROR, statusCode: 500 },
  medical: { code: ERROR_CODES.UNEXPECTED_ERROR, statusCode: 500 },
};

/** axios가 요청을 끊은 경우(우리 기한 timeout 또는 AbortSignal) */
const TIMEOUT_CODES = new Set(['ECONNABORTED', 'ETIMEDOUT', 'ERR_CANCELED']);

const reasonOf = (cause) =>
  cause && (TIMEOUT_CODES.has(cause.code) || cause.name === 'CanceledError')
    ? 'timeout'
    : 'upstream';

/** 5xx 응답이나, 응답 없이 끊긴 네트워크 오류(ECONNRESET 등)만 일시 오류로 본다 */
const isTransient = (cause) => {
  if (!cause) return false;
  if (cause.response) return cause.response.status >= 500;
  return Boolean(cause.code) && !TIMEOUT_CODES.has(cause.code);
};

class ProviderUnavailable extends ServerError {
  /**
   * @param {'weather'|'airQuality'|'medical'} provider 실패한 정보 종류
   * @param {{ code: string, statusCode?: number, details?: object, cause?: Error,
   *           reason?: string, transient?: boolean }} options
   */
  constructor(provider, { code, statusCode = 500, details = {}, cause, reason, transient } = {}) {
    super(code, statusCode, details);
    this.name = 'ProviderUnavailable';
    this.provider = provider;
    this.reason = reason || reasonOf(cause);
    this.transient = transient === undefined ? isTransient(cause) : transient;
    if (cause) this.cause = cause;
  }

  static is(error) {
    return error instanceof ProviderUnavailable;
  }

  /**
   * 래퍼가 직접 만드는 실패. 응답은 그 Route가 쓰던 기존 오류 코드로 나간다.
   * @param {'weather'|'airQuality'|'medical'} provider
   * @param {'timeout'|'circuit_open'|'upstream'} reason
   */
  static of(provider, reason) {
    return new ProviderUnavailable(provider, {
      ...LEGACY_ERRORS[provider],
      reason,
      transient: false,
    });
  }
}

module.exports = { ProviderUnavailable, LEGACY_ERRORS };
