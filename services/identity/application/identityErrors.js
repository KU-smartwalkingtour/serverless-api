/**
 * #49 · P1 5절. 신원 공급자 오류를 기존 API 오류로 바꾼다. AS-IS authService.handleCognitoError와 같은 응답이다.
 * 공급자 밖의 오류(프로필 저장 실패 등)도 기존처럼 500 UNEXPECTED_ERROR와 originalError로 보낸다.
 */
const { logger } = require('../../../src/utils/logger');
const { ServerError, ERROR_CODES } = require('../../../src/utils/error');
const { REASONS, IdentityProviderError } = require('../ports/IdentityProvider');

const toServerError = (err) => {
  if (ServerError.isServerError(err)) return err;
  logger.error('Cognito Error', { name: err?.name, message: err?.message });
  if (!(err instanceof IdentityProviderError)) {
    return new ServerError(ERROR_CODES.UNEXPECTED_ERROR, 500, { originalError: err?.message });
  }
  switch (err.reason) {
    case REASONS.EMAIL_ALREADY_EXISTS:
      return new ServerError(ERROR_CODES.EMAIL_ALREADY_EXISTS, 409);
    case REASONS.USER_NOT_FOUND:
      return new ServerError(ERROR_CODES.USER_NOT_FOUND, 404);
    case REASONS.INVALID_CREDENTIALS:
      return new ServerError(ERROR_CODES.INVALID_CREDENTIALS, 401, {
        message: '아이디 또는 비밀번호가 잘못되었습니다.',
      });
    case REASONS.CODE_MISMATCH:
      return new ServerError(ERROR_CODES.INVALID_VERIFICATION_CODE, 400);
    case REASONS.CODE_EXPIRED:
      return new ServerError(ERROR_CODES.INVALID_VERIFICATION_CODE, 400, {
        message: '인증 코드가 만료되었습니다.',
      });
    case REASONS.RATE_LIMITED:
      return new ServerError(ERROR_CODES.RATE_LIMIT_EXCEEDED, 429);
    case REASONS.INVALID_PARAMETER:
      return new ServerError(ERROR_CODES.VALIDATION_FAILED, 400, { message: err.message });
    case REASONS.USER_NOT_CONFIRMED:
      return new ServerError(ERROR_CODES.UNAUTHORIZED, 401, {
        message: '이메일 인증이 완료되지 않았습니다.',
      });
    default:
      return new ServerError(ERROR_CODES.UNEXPECTED_ERROR, 500, { originalError: err.message });
  }
};

/** fn의 모든 실패를 기존 응답 오류로 바꿔 던진다. */
const withIdentityErrors = async (fn) => {
  try {
    return await fn();
  } catch (err) {
    throw toServerError(err);
  }
};

/** 기존 zod 검사 실패 응답. zod 4에서 error.errors가 없어 details가 비는 현재 동작(#29)도 그대로 둔다. */
const requireValid = (schema, body) => {
  const validation = schema.safeParse(body);
  if (!validation.success) {
    throw new ServerError(ERROR_CODES.VALIDATION_FAILED, 400, {
      errors: validation.error.errors,
    });
  }
};

module.exports = { toServerError, withIdentityErrors, requireValid };
