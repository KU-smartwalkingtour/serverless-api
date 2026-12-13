/** #49 · P1 5절. 사용자 위치 저장. 의존 포트: UserLocationStore(updateCoordinates). */
const { logger } = require('../../../src/utils/logger');
const { systemNow } = require('./clock');

const makeUpdateCoordinates =
  ({ userLocationStore, now = systemNow }) =>
  async ({ userId, latitude, longitude }) => {
    await userLocationStore.updateCoordinates({ userId, latitude, longitude, at: now() });
    logger.info('User coordinates updated', { userId, latitude, longitude });
    return { message: '위치가 성공적으로 업데이트되었습니다.' };
  };

module.exports = { makeUpdateCoordinates };
