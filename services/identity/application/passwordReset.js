/** #49 · P1 5절. 비밀번호 재설정 코드 전송·확인. 의존: IdentityProvider. */
const { z } = require('zod');
const { logger } = require('../../../src/utils/logger');
const { forgotPasswordSchema } = require('../../../src/utils/validation');
const { requireValid, withIdentityErrors } = require('./identityErrors');

const verifySchema = forgotPasswordSchema.extend({
  code: z.string().min(1, '인증 코드를 입력해주세요.'),
  newPassword: z.string().min(8, '비밀번호는 최소 8자 이상이어야 합니다.'),
});

const makeSendPasswordReset =
  ({ identityProvider }) =>
  async (body) => {
    requireValid(forgotPasswordSchema, body);
    const { email } = body;
    return withIdentityErrors(async () => {
      await identityProvider.sendPasswordResetCode(email);
      logger.info('Password reset code sent via Cognito', { email });
      return { message: '해당 이메일로 비밀번호 재설정 코드가 전송되었습니다.' };
    });
  };

const makeConfirmPasswordReset =
  ({ identityProvider }) =>
  async (body) => {
    requireValid(verifySchema, body);
    const { email, code, newPassword } = body;
    return withIdentityErrors(async () => {
      await identityProvider.confirmPasswordReset({ email, code, newPassword });
      logger.info('Password reset confirmed via Cognito', { email });
      return { message: '비밀번호가 성공적으로 재설정되었습니다.' };
    });
  };

module.exports = { makeSendPasswordReset, makeConfirmPasswordReset };
