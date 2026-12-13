/**
 * #59 · D12(P3 3절, PROCESS_VIEW PV-3). 회원 탈퇴를 단계별 멱등으로 실행한다. 이벤트·큐·Lambda 간 호출은 쓰지 않는다.
 * 의존: UserCourseStore(removeAllForUser), UserProfileStore(deactivate), AuthTokenStore(revokeAll),
 *       IdentityProvider(disableUser, signOutEverywhere).
 *
 * 1. 사용자 데이터 정리: USER_COURSE의 저장·최근·걷기 기록을 지운다. 지울 것이 없어도 성공한다.
 * 2. 프로필 비활성: 이미 탈퇴했으면 처음 시각을 유지한다. 이어서 기존 레거시 토큰 행을 폐기한다(AS-IS와 같다).
 * 3. 계정 차단: AdminDisableUser → AdminUserGlobalSignOut. 이미 비활성인 계정도 성공한다.
 *
 * 계정 차단을 마지막에 둔다. 앞 단계에서 실패해도 사용자는 아직 로그인할 수 있으므로 같은 요청을 다시 보내 끝낸다.
 * 3단계 도중 실패하면 기존 access token(15분)으로 재호출하거나, 로그인 보정 경로(session.js)가 3단계를 다시 실행한다.
 */
const { logger } = require('../../../src/utils/logger');
const { systemNow } = require('./clock');

/** 3단계: 계정 차단. 로그인 보정 경로도 이 함수를 쓴다. */
const blockAccount = async (identityProvider, userId) => {
  await identityProvider.disableUser(userId);
  await identityProvider.signOutEverywhere(userId);
};

const makeWithdraw =
  ({ userCourseStore, userProfileStore, authTokenStore, identityProvider, now = systemNow }) =>
  async (userId) => {
    const at = now();
    const { removed } = await userCourseStore.removeAllForUser({ userId });
    logger.info('Withdrawal step 1: user data removed', { userId, removed });

    await userProfileStore.deactivate({ userId, at });
    await authTokenStore.revokeAll({ userId, at });
    logger.info('Withdrawal step 2: profile deactivated', { userId });

    await blockAccount(identityProvider, userId);
    logger.info('User withdrawn: account disabled and signed out', { userId });
    return { message: '회원탈퇴 처리가 완료되었습니다.' };
  };

module.exports = { makeWithdraw, blockAccount };
