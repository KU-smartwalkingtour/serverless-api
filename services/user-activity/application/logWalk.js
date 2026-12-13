/**
 * #49 · #57 (D10, QR2.1, P3 1절). 걷기 기록 저장(UC2.4). 의존 포트: WalkLog(recordOnce).
 *
 * 앱이 걷기마다 만든 키(Idempotency-Key)를 requestId로 넘기면, 같은 키의 재전송은 한 번만 반영되고 처음과 같은
 * 응답을 받는다. 같은 키에 다른 거리면 WalkLog가 ConflictError를 던진다.
 *
 * 키가 없으면(지금 앱은 보내지 않는다, CON-2) P3 8절의 과도기 규칙대로 서버가 새 키를 만들어 기존처럼 한 번 반영한다.
 * 이 경우 재전송을 막지 못하므로 결과에 idempotent: false를 돌려주고, 핸들러가 응답 헤더로 경고한다.
 * 입력 검증(0 초과 100 km 이하)은 핸들러의 스키마가 먼저 하고, WalkLog도 같은 범위를 다시 확인한다.
 */
const { randomUUID } = require('node:crypto');
const { logger } = require('../../../src/utils/logger');
const { systemNow } = require('./clock');

/** 서버가 만든 키. 앱이 보낸 키와 섞이지 않게 접두어를 둔다. */
const serverRequestId = () => `server:${randomUUID()}`;

const makeLogWalk =
  ({ walkLog, now = systemNow, newRequestId = serverRequestId }) =>
  async ({ userId, distanceKm, requestId }) => {
    const idempotent = Boolean(requestId);
    const key = idempotent ? requestId : newRequestId();
    const { new_total } = await walkLog.recordOnce({
      userId,
      requestId: key,
      km: distanceKm,
      walkedAt: now(),
    });
    logger.info('Walk distance logged', { userId, distanceKm, newTotal: new_total, idempotent });
    return {
      body: { message: '걷기 거리가 성공적으로 기록되었습니다.', new_total },
      idempotent,
    };
  };

module.exports = { makeLogWalk };
