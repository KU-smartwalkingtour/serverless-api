const { logger } = require('../../../src/utils/logger');
const { ProviderUnavailable } = require('../ports/ProviderUnavailable');
const { wrapPort } = require('./wrapPort');

const realSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * 재시도 래퍼. 일시 오류(ProviderUnavailable.transient: 5xx, 네트워크 오류)에만, 남은 기한 안에서만
 * retries번 다시 부른다. 대기 시간은 baseDelayMs에 jitter(0.5~1.5배)를 섞는다.
 * 남은 기한이 (대기 + minAttemptMs)보다 짧으면 재시도하지 않는다(P4 2.2).
 *
 * 요청 기한은 여기서 정해 안쪽(기한 래퍼, 어댑터)에 넘긴다. 두 번째 시도도 같은 기한을 나눠 쓴다.
 *
 * @param {keyof import('../ports').PORTS} portName
 * @param {object} inner
 * @param {{ provider: string, budgetMs: number, retries: number, baseDelayMs: number,
 *           minAttemptMs: number, now?: () => number, sleep?: (ms: number) => Promise<void>,
 *           random?: () => number }} options
 */
const withRetry = (
  portName,
  inner,
  {
    provider,
    budgetMs,
    retries,
    baseDelayMs,
    minAttemptMs,
    now = Date.now,
    sleep = realSleep,
    random = Math.random,
  },
) =>
  wrapPort(portName, inner, async (call, _arg, options) => {
    const opts = { ...options, deadlineAt: options.deadlineAt ?? now() + budgetMs };

    for (let attempt = 0; ; attempt += 1) {
      try {
        return await call(opts);
      } catch (error) {
        if (!ProviderUnavailable.is(error) || !error.transient || attempt >= retries) throw error;

        const delay = Math.round(baseDelayMs * (0.5 + random()));
        const remaining = opts.deadlineAt - now();
        if (remaining < delay + minAttemptMs) {
          logger.warn('Provider retry skipped: not enough time left', { provider, remaining });
          throw error;
        }
        logger.warn('Provider retry', {
          provider,
          attempt: attempt + 1,
          delay,
          reason: error.reason,
        });
        await sleep(delay);
      }
    }
  });

module.exports = { withRetry };
