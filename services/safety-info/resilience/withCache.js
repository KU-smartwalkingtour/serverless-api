const { logger } = require('../../../src/utils/logger');
const { wrapPort } = require('./wrapPort');

/** null, 빈 목록은 저장하지 않는다. 일시적인 "자료 없음"이나 외부 오류 응답을 TTL 동안 굳히지 않기 위해서다. */
const isCacheable = (value) =>
  value !== null && value !== undefined && !(Array.isArray(value) && value.length === 0);

/**
 * 캐시 래퍼(가장 바깥, Cache-Aside). 같은 키는 TTL 동안 SafetyCache에서 답한다.
 * 캐시 적중이면 Circuit Breaker, 재시도, 외부 호출을 모두 건너뛴다.
 *
 * 캐시 저장소 오류는 삼킨다(fail-open). 캐시가 고장 나도 외부 정보 조회는 그대로 된다.
 *
 * @param {keyof import('../ports').PORTS} portName
 * @param {object} inner
 * @param {{ provider: string, cache: import('../ports/SafetyCache').SafetyCache,
 *           keyOf: (arg: any, nowMs: number) => string|null, ttlMs: number,
 *           now?: () => number }} options
 */
const withCache = (portName, inner, { provider, cache, keyOf, ttlMs, now = Date.now }) =>
  wrapPort(portName, inner, async (call, arg, options) => {
    const key = keyOf(arg, now());
    if (!key) return call(options);

    try {
      const cached = await cache.get(key);
      if (cached !== null && cached !== undefined) {
        logger.info('Provider cache hit', { provider, key });
        return cached;
      }
    } catch (error) {
      logger.warn('Provider cache read failed', { provider, error: error.message });
    }

    const value = await call(options);
    if (isCacheable(value)) {
      try {
        await cache.put({ key, value, expiresAt: new Date(now() + ttlMs).toISOString() });
      } catch (error) {
        logger.warn('Provider cache write failed', { provider, error: error.message });
      }
    }
    return value;
  });

module.exports = { withCache, isCacheable };
