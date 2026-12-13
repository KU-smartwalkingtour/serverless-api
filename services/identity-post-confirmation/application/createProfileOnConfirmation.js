/**
 * #58 · D11(P3 2절): 가입 확인 직후 프로필을 만든다. 의존: UserProfileStore(create).
 * create는 attribute_not_exists 조건부 Put이라 트리거가 다시 불리거나 로그인 보정과 겹쳐도 프로필은 하나다.
 * 저장이 실패하면 그대로 던진다. Cognito는 이 실패에도 계정 확인을 되돌리지 않으므로(#70 실측)
 * 남은 "확인된 계정 + 프로필 없음"은 identity의 로그인·프로필 조회 보정 경로가 메운다.
 */
const { newProfile } = require('../../../src/utils/newProfile');

const systemNow = () => new Date().toISOString();

const makeCreateProfileOnConfirmation =
  ({ userProfileStore, now = systemNow }) =>
  async ({ userId, email, nickname }) => {
    if (!userId || !email) throw new Error('PostConfirmation event has no sub or email');
    return userProfileStore.create(newProfile({ userId, email, nickname }, now()));
  };

module.exports = { makeCreateProfileOnConfirmation };
