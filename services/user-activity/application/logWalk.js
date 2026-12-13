/**
 * #49 · P1 5절. 걷기 기록 저장(UC2.4). 의존 포트: WalkLog(record).
 * 입력 검증(양수 거리)은 핸들러의 기존 스키마가 먼저 한다. 같은 요청이 두 번 오면 두 번 더해진다(#57에서 해결).
 */
const { logger } = require('../../../src/utils/logger');
const { systemNow } = require('./clock');

const makeLogWalk =
  ({ walkLog, now = systemNow }) =>
  async ({ userId, distanceKm }) => {
    const { new_total } = await walkLog.record({ userId, km: distanceKm, at: now() });
    logger.info('Walk distance logged', { userId, distanceKm, newTotal: new_total });
    return { message: '걷기 거리가 성공적으로 기록되었습니다.', new_total };
  };

module.exports = { makeLogWalk };
