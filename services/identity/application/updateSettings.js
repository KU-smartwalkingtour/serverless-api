/** #49 · P1 5절. 프로필 설정 변경(UC2.1). 의존: UserProfileStore(update). */
const { logger } = require('../../../src/utils/logger');
const { ServerError, ERROR_CODES } = require('../../../src/utils/error');
const { systemNow } = require('./clock');

const SETTING_FIELDS = Object.freeze([
  'nickname',
  'language',
  'distance_unit',
  'is_dark_mode_enabled',
  'allow_location_storage',
]);

const makeUpdateSettings =
  ({ userProfileStore, now = systemNow }) =>
  async (userId, body) => {
    // 허용 필드만 고른다. 나머지 요청 필드는 기존처럼 무시한다.
    const changes = Object.fromEntries(
      SETTING_FIELDS.filter((field) => body[field] !== undefined).map((f) => [f, body[f]]),
    );
    if (Object.keys(changes).length === 0) {
      throw new ServerError(ERROR_CODES.NO_FIELDS_TO_UPDATE, 400);
    }
    const settings = await userProfileStore.update({ userId, changes, at: now() });
    logger.info('User settings updated', { userId });
    return settings;
  };

module.exports = { makeUpdateSettings, SETTING_FIELDS };
