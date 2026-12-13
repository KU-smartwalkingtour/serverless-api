/**
 * #60 · F6. 비밀번호 변경을 Cognito ChangePassword로 한다. 의존: IdentityProvider(changePassword).
 * 레거시 AUTH_DATA 비밀번호 행(PASSWORD_ITEM)은 더 이상 읽거나 쓰지 않는다(P3 3절 결정).
 * 응답은 기존과 같다(CON-2): 필드 누락 400 VALIDATION_FAILED, 현재 비밀번호 불일치 401 INVALID_CREDENTIALS.
 * 새 비밀번호가 User Pool 정책에 맞지 않으면 400 VALIDATION_FAILED와 Cognito 안내 문구다(새 경우,
 * InvalidParameterException과 같은 형식). INVALID_PASSWORD 코드는 기본 문구가 "현재 비밀번호 불일치"라 쓰지 않는다.
 */
const { logger } = require('../../../src/utils/logger');
const { ServerError, ERROR_CODES } = require('../../../src/utils/error');
const { REASONS, IdentityProviderError } = require('../ports/IdentityProvider');
const { toServerError } = require('./identityErrors');

const toChangePasswordError = (err) => {
  if (err instanceof IdentityProviderError && err.reason === REASONS.INVALID_CREDENTIALS) {
    // 기존 응답과 같게 details 없이 401을 돌려준다.
    return new ServerError(ERROR_CODES.INVALID_CREDENTIALS, 401);
  }
  if (err instanceof IdentityProviderError && err.reason === REASONS.INVALID_PASSWORD) {
    return new ServerError(ERROR_CODES.VALIDATION_FAILED, 400, { message: err.message });
  }
  return toServerError(err);
};

const makeChangePassword =
  ({ identityProvider }) =>
  async ({ userId, accessToken }, body) => {
    const { currentPassword, newPassword } = body;
    if (!currentPassword || !newPassword) {
      throw new ServerError(ERROR_CODES.VALIDATION_FAILED, 400);
    }
    if (!accessToken) {
      throw new ServerError(ERROR_CODES.UNAUTHORIZED, 401, { message: '토큰이 필요합니다.' });
    }
    try {
      await identityProvider.changePassword({ accessToken, currentPassword, newPassword });
    } catch (err) {
      throw toChangePasswordError(err);
    }
    logger.info('Password changed via Cognito', { userId });
    return { message: '비밀번호가 성공적으로 변경되었습니다.' };
  };

module.exports = { makeChangePassword };
