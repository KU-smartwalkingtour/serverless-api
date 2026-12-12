/**
 * #49 · P1 5절. 기존 비밀번호 변경. 의존: PasswordCredentialStore(getHash, updateHash).
 * Cognito가 아니라 AUTH_DATA의 기존 비밀번호 행을 쓰는 AS-IS 동작을 그대로 둔다(D5 정리는 #69).
 */
const bcrypt = require('bcryptjs');
const { logger } = require('../../../src/utils/logger');
const { ServerError, ERROR_CODES } = require('../../../src/utils/error');
const { systemNow } = require('./clock');

const BCRYPT_SALT_ROUNDS = 10;

const makeChangePassword =
  ({ passwordCredentialStore, now = systemNow, saltRounds = BCRYPT_SALT_ROUNDS }) =>
  async (userId, body) => {
    const { currentPassword, newPassword } = body;
    if (!currentPassword || !newPassword) {
      throw new ServerError(ERROR_CODES.VALIDATION_FAILED, 400);
    }
    const passwordHash = await passwordCredentialStore.getHash(userId);
    if (!passwordHash) throw new ServerError(ERROR_CODES.USER_NOT_FOUND, 404);
    if (!(await bcrypt.compare(currentPassword, passwordHash))) {
      throw new ServerError(ERROR_CODES.INVALID_CREDENTIALS, 401);
    }
    await passwordCredentialStore.updateHash({
      userId,
      passwordHash: await bcrypt.hash(newPassword, saltRounds),
      at: now(),
    });
    logger.info('Password changed', { userId });
    return { message: '비밀번호가 성공적으로 변경되었습니다.' };
  };

module.exports = { makeChangePassword, BCRYPT_SALT_ROUNDS };
