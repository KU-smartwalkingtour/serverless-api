/**
 * #49 · P1 5절. 가입·로그인·토큰 갱신·로그아웃·비밀번호 재설정에 쓰는 외부 신원 공급자(Cognito) 포트.
 * 어댑터는 공급자 오류를 IdentityProviderError(reason)로 바꾸고, 모르는 오류는 그대로 던진다.
 * HTTP 상태 코드로의 변환은 유스케이스(application/identityErrors.js)가 한다.
 *
 * @typedef {{accessToken:string, refreshToken?:string, idToken:string, expiresIn:number}} Tokens
 * @typedef {Object} IdentityProvider
 * @property {(input:{email:string, password:string, nickname?:string}) => Promise<{userId:string}>} signUp
 * @property {(email:string) => Promise<void>} confirmSignUp  관리자 권한으로 가입 확인과 이메일 인증 표시
 * @property {(input:{email:string, password:string}) => Promise<Tokens>} authenticate
 * @property {(refreshToken:string) => Promise<Tokens>} refresh
 * @property {(accessToken:string) => Promise<void>} signOut
 * @property {(email:string) => Promise<void>} sendPasswordResetCode
 * @property {(input:{email:string, code:string, newPassword:string}) => Promise<void>} confirmPasswordReset
 * @property {(userId:string) => Promise<void>} disableUser
 *   #59 · D12: 계정을 비활성화해 로그인과 토큰 재발급을 막는다(관리자 권한). 이미 비활성이거나 없는 계정도 성공이다
 * @property {(input:{accessToken:string, currentPassword:string, newPassword:string}) => Promise<void>} changePassword
 *   #60: 로그인한 사용자의 access token으로 비밀번호를 바꾼다(관리자 권한 불필요). 현재 비밀번호가 틀리거나
 *   토큰이 유효하지 않으면 INVALID_CREDENTIALS, 새 비밀번호가 정책에 맞지 않으면 INVALID_PASSWORD
 * @property {(userId:string) => Promise<void>} signOutEverywhere
 *   #59 · D12: 이 사용자에게 발급된 refresh token을 모두 폐기한다(관리자 권한). 없는 계정도 성공이다
 * @property {(accessToken:string) => Promise<{userId:string, email:string, nickname:string|null}>} getUser
 *   #58 · D11: access token 주인의 신원(sub, email, nickname). 프로필 보정 경로가 쓴다(관리자 권한 불필요).
 *   토큰이 유효하지 않으면 INVALID_CREDENTIALS
 */
const METHODS = Object.freeze([
  'signUp',
  'confirmSignUp',
  'authenticate',
  'refresh',
  'signOut',
  'sendPasswordResetCode',
  'confirmPasswordReset',
  'disableUser',
  'signOutEverywhere',
  'changePassword',
  'getUser',
]);

const REASONS = Object.freeze({
  EMAIL_ALREADY_EXISTS: 'EMAIL_ALREADY_EXISTS',
  USER_NOT_FOUND: 'USER_NOT_FOUND',
  INVALID_CREDENTIALS: 'INVALID_CREDENTIALS',
  CODE_MISMATCH: 'CODE_MISMATCH',
  CODE_EXPIRED: 'CODE_EXPIRED',
  RATE_LIMITED: 'RATE_LIMITED',
  INVALID_PARAMETER: 'INVALID_PARAMETER',
  USER_NOT_CONFIRMED: 'USER_NOT_CONFIRMED',
  INVALID_PASSWORD: 'INVALID_PASSWORD',
});

class IdentityProviderError extends Error {
  /** @param {keyof typeof REASONS} reason  @param {string} message 공급자가 준 원래 메시지 */
  constructor(reason, message, options) {
    super(message, options);
    this.name = 'IdentityProviderError';
    this.reason = reason;
  }
}

module.exports = { METHODS, REASONS, IdentityProviderError };
