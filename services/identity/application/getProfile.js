/**
 * #116 · P1 2절, PORT_CONTRACTS 1절.
 * #58 · D11 보정: 프로필이 없으면 요청의 access token으로 신원을 읽어 그 자리에서 만든다(ensureProfile).
 * 토큰이 없거나, 공급자가 토큰을 거부하거나, 토큰 주인이 요청 사용자와 다르면 기존처럼 404다.
 */
const { ServerError, ERROR_CODES } = require('../../../src/utils/error');
const { IdentityProviderError } = require('../ports/IdentityProvider');
const { makeEnsureProfile } = require('./ensureProfile');

const notFound = () => new ServerError(ERROR_CODES.USER_NOT_FOUND, 404);

const recoverProfile = async (deps, userId, accessToken) => {
  if (!accessToken || !deps.identityProvider) throw notFound();
  let recovered;
  try {
    recovered = await makeEnsureProfile(deps)(accessToken, { expectedUserId: userId });
  } catch (err) {
    if (err instanceof IdentityProviderError) throw notFound();
    throw err;
  }
  if (!recovered) throw notFound();
  return recovered.profile;
};

const makeGetProfile =
  ({ userProfileStore, userCourseStore, identityProvider, now }) =>
  async (userId, accessToken) => {
    const profile =
      (await userProfileStore.get(userId)) ??
      (await recoverProfile({ identityProvider, userProfileStore, now }, userId, accessToken));
    const counts = await userCourseStore.getCounts({ userId });
    return { ...profile, ...counts };
  };
module.exports = { makeGetProfile };
