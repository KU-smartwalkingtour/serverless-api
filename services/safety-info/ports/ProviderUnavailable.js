const { ServerError } = require('../../../src/utils/error');

/**
 * Provider 포트가 정한 유일한 실패 타입. 어댑터는 외부 오류(HTTP 오류, 네트워크 오류,
 * 응답 형식 오류, 설정 누락)를 모두 이 타입으로 바꿔 던진다(P4 1절, LSP).
 *
 * 지금은 기존 응답(CON-2)을 지키려고 ServerError를 상속하고, 기존 코드가 쓰던 오류 코드와
 * 상태 코드를 그대로 싣는다. 출처별 상태와 503 응답은 #64(D16)에서 이 타입을 보고 정한다.
 */
class ProviderUnavailable extends ServerError {
  /**
   * @param {'weather'|'airQuality'|'medical'} provider 실패한 정보 종류
   * @param {{ code: string, statusCode?: number, details?: object, cause?: Error }} legacy
   */
  constructor(provider, { code, statusCode = 500, details = {}, cause } = {}) {
    super(code, statusCode, details);
    this.name = 'ProviderUnavailable';
    this.provider = provider;
    if (cause) this.cause = cause;
  }

  static is(error) {
    return error instanceof ProviderUnavailable;
  }
}

module.exports = { ProviderUnavailable };
