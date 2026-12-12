/**
 * #49 · P1 5절. 회원 탈퇴. 의존: UserProfileStore(deactivate), AuthTokenStore(revokeAll).
 * 기존 순서를 유지한다: 프로필 비활성화가 성공한 뒤에만 토큰을 폐기한다. 단계별 재처리(D12)는 #59에서 한다.
 */
const { logger } = require('../../../src/utils/logger');
const { systemNow } = require('./clock');

const makeWithdraw =
  ({ userProfileStore, authTokenStore, now = systemNow }) =>
  async (userId) => {
    const at = now();
    await userProfileStore.deactivate({ userId, at });
    await authTokenStore.revokeAll({ userId, at });
    logger.info('User soft deleted', { userId });
    return { message: '회원탈퇴 처리가 완료되었습니다.' };
  };

module.exports = { makeWithdraw };
