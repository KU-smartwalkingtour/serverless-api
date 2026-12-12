/** #116 · P1 2절, PORT_CONTRACTS 1절. */
const { ServerError, ERROR_CODES } = require('../../../src/utils/error');

const makeGetProfile =
  ({ userProfileStore, userCourseStore }) =>
  async (userId) => {
    const profile = await userProfileStore.get(userId);
    if (!profile) throw new ServerError(ERROR_CODES.USER_NOT_FOUND, 404);
    const counts = await userCourseStore.getCounts({ userId });
    return { ...profile, ...counts };
  };
module.exports = { makeGetProfile };
