/**
 * #58 · D11(P3 2절) 보정 경로. 의존: IdentityProvider(getUser), UserProfileStore(create).
 * 가입 확인 트리거가 실패해도 Cognito는 계정 확인을 되돌리지 않는다(#70 실측). 그 "확인된 계정 + 프로필 없음"을
 * 로그인과 프로필 조회 때 메운다. 신원은 사용자의 access token으로 Cognito에서 읽는다.
 * create는 조건부라 트리거와 동시에 실행돼도 프로필은 하나이고, 이미 있으면 저장된 프로필을 돌려준다.
 */
const { logger } = require('../../../src/utils/logger');
const { newProfile } = require('../../../src/utils/newProfile');
const { systemNow } = require('./clock');

/**
 * expectedUserId를 주면 토큰 주인이 그 사용자일 때만 만든다. 다르면 아무것도 쓰지 않고 null을 돌려준다.
 * @returns {Promise<{ userId: string, profile: object } | null>}
 */
const makeEnsureProfile =
  ({ identityProvider, userProfileStore, now = systemNow }) =>
  async (accessToken, { expectedUserId } = {}) => {
    const identity = await identityProvider.getUser(accessToken);
    if (expectedUserId !== undefined && identity.userId !== expectedUserId) return null;
    // #28: 로거가 객체 인자를 빠뜨려도 남도록 메시지에 넣는다.
    logger.warn(`Profile missing for confirmed account, creating it: ${identity.userId}`);
    const profile = await userProfileStore.create(newProfile(identity, now()));
    return { userId: identity.userId, profile };
  };

module.exports = { makeEnsureProfile };
