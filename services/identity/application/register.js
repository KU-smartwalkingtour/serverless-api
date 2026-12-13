/**
 * #49 · P1 5절. 회원 가입. 의존: IdentityProvider(signUp, confirmSignUp).
 * 순서: 공급자 가입 → 자동 확인(실패해도 계속).
 * #58 · D11: 프로필은 여기서 만들지 않는다. 가입 확인 직후 Cognito Post-Confirmation 트리거
 * (services/identity-post-confirmation)가 만들고, 트리거가 실패하면 로그인·프로필 조회 보정 경로가 만든다.
 * 그래서 확인 단계가 실패해도(트리거 실패 포함) 가입 응답은 기존처럼 201이다.
 */
const { logger } = require('../../../src/utils/logger');
const { registerSchema } = require('../../../src/utils/validation');
const { requireValid, withIdentityErrors } = require('./identityErrors');

const makeRegister =
  ({ identityProvider }) =>
  async (body) => {
    requireValid(registerSchema, body);
    const { email, password, nickname } = body;
    return withIdentityErrors(async () => {
      const { userId } = await identityProvider.signUp({ email, password, nickname });
      try {
        await identityProvider.confirmSignUp(email);
        logger.info('User auto-confirmed and email verified via Admin commands', { email });
      } catch (confirmErr) {
        logger.error('Failed to auto-confirm user or verify email', {
          error: confirmErr.message,
          email,
        });
      }
      logger.info('User registered in Cognito', { userId, email });
      return {
        message: '회원가입이 완료되었습니다.',
        user: { id: userId, email, nickname },
        userConfirmed: true,
      };
    });
  };

module.exports = { makeRegister };
