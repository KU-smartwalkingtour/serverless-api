const { logger } = require('../../../src/utils/logger');
const { ProviderUnavailable } = require('../ports/ProviderUnavailable');
const { wrapPort } = require('./wrapPort');

/** null, 빈 목록은 저장하지 않는다. 일시적인 "자료 없음"이나 외부 오류 응답을 TTL 동안 굳히지 않기 위해서다. */
const isCacheable = (value) =>
  value !== null && value !== undefined && !(Array.isArray(value) && value.length === 0);

/**
 * 캐시 래퍼(가장 바깥, Cache-Aside + Graceful Degradation).
 *
 * 1. 같은 키의 유효한 값이 있으면 그대로 준다. Circuit Breaker, 재시도, 외부 호출을 모두 건너뛴다.
 * 2. 없으면 안쪽을 부르고, 성공하면 키와 stale 키에 함께 저장한다.
 * 3. 안쪽이 ProviderUnavailable(기한 초과, 차단, 외부 오류)로 실패하면 stale 키의 값을 대신 준다(#64, D16).
 *    만료됐어도 보존 기간 안이면 쓴다. 이때 options.onStale을 불러 부른 쪽이 출처 상태를 stale로 알게 한다.
 *    stale 값도 없으면 원래 오류를 그대로 던진다.
 *
 * 반환값은 언제나 포트가 정한 내부 모델이다(LSP). stale 여부는 반환값이 아니라 onStale로만 알린다.
 * 캐시 저장소 오류는 삼킨다(fail-open). 캐시가 고장 나도 외부 정보 조회는 그대로 된다.
 *
 * @param {keyof import('../ports').PORTS} portName
 * @param {object} inner
 * @param {{ provider: string, cache: import('../../../layers/data-access/nodejs/ports/SafetyCache').SafetyCache,
 *           keyOf: (arg: any, nowMs: number) => string|null,
 *           staleKeyOf?: (arg: any) => string|null, ttlMs: number,
 *           now?: () => number }} options staleKeyOf가 없으면 keyOf의 키를 stale 키로도 쓴다
 */
const withCache = (
  portName,
  inner,
  { provider, cache, keyOf, staleKeyOf, ttlMs, now = Date.now },
) =>
  wrapPort(portName, inner, async (call, arg, options) => {
    const key = keyOf(arg, now());
    if (!key) return call(options);
    const staleKey = (staleKeyOf ? staleKeyOf(arg) : key) || key;

    try {
      const cached = await cache.get(key);
      if (cached !== null && cached !== undefined) {
        logger.info('Provider cache hit', { provider, key });
        return cached;
      }
    } catch (error) {
      logger.warn('Provider cache read failed', { provider, error: error.message });
    }

    let value;
    try {
      value = await call(options);
    } catch (error) {
      if (!ProviderUnavailable.is(error)) throw error;
      const entry = await readStale(cache, staleKey, provider);
      if (!entry) throw error;
      logger.warn('Provider stale cache used', {
        provider,
        key: staleKey,
        expiresAt: entry.expiresAt,
        reason: error.reason,
      });
      options.onStale?.({ provider, expiresAt: entry.expiresAt, reason: error.reason });
      return entry.value;
    }

    if (isCacheable(value)) {
      const expiresAt = new Date(now() + ttlMs).toISOString();
      const keys = staleKey === key ? [key] : [key, staleKey];
      for (const k of keys) {
        try {
          await cache.put({ key: k, value, expiresAt });
        } catch (error) {
          logger.warn('Provider cache write failed', { provider, error: error.message });
        }
      }
    }
    return value;
  });

/** stale 값 읽기. 저장소 오류는 "값 없음"으로 본다(fail-open). */
const readStale = async (cache, key, provider) => {
  try {
    return await cache.get(key, { allowStale: true });
  } catch (error) {
    logger.warn('Provider stale cache read failed', { provider, error: error.message });
    return null;
  }
};

module.exports = { withCache, isCacheable };
