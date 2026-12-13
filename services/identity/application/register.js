/**
 * #49 · P1 5절. 회원 가입. 의존: IdentityProvider(signUp, confirmSignUp), UserProfileStore(create).
 * 순서는 기존과 같다: 공급자 가입 → 자동 확인(실패해도 계속) → 프로필 생성.
 * 가입 중 실패 복구(D11)는 #58에서 바꾼다.
 */
const { logger } = require('../../../src/utils/logger');
const { registerSchema } = require('../../../src/utils/validation');
const { systemNow } = require('./clock');
const { requireValid, withIdentityErrors } = require('./identityErrors');

const makeRegister =
  ({ identityProvider, userProfileStore, now = systemNow }) =>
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
      const at = now();
      await userProfileStore.create({
        userId,
        email,
        nickname: nickname || null,
        is_active: true,
        created_at: at,
        updated_at: at,
        deleted_at: null,
        language: 'ko',
        distance_unit: 'km',
        is_dark_mode_enabled: false,
        allow_location_storage: false,
      });
      logger.info('User registered in Cognito and DynamoDB', { userId, email });
      return {
        message: '회원가입이 완료되었습니다.',
        user: { id: userId, email, nickname },
        userConfirmed: true,
      };
    });
  };

module.exports = { makeRegister };
