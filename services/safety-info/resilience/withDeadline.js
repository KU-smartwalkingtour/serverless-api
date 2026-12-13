const { logger } = require('../../../src/utils/logger');
const { ProviderUnavailable, LEGACY_ERRORS } = require('../ports/ProviderUnavailable');
const { wrapPort } = require('./wrapPort');

/**
 * 시도 하나가 시도당 timeout에 걸려 끊긴 실패. 요청 기한은 아직 남았으므로 재시도할 수 있다(transient).
 * 요청 기한 자체가 지난 실패(ProviderUnavailable.of(…, 'timeout'))는 재시도하지 않는다.
 */
const attemptTimedOut = (provider) =>
  new ProviderUnavailable(provider, {
    ...LEGACY_ERRORS[provider],
    reason: 'timeout',
    transient: true,
  });

/**
 * 요청 기한 래퍼(가장 안쪽). 기한(options.deadlineAt, 없으면 지금 + budgetMs)까지 답이 없으면
 * 안쪽 호출을 AbortSignal로 끊고 ProviderUnavailable(timeout)을 던진다.
 *
 * #143: attemptTimeoutMs가 있으면 시도 하나는 min(남은 기한, attemptTimeoutMs)만 쓴다.
 * #70 실측에서 기상청은 0.5초 안에 답하거나 3초가 지나도 답이 없었다. 첫 시도가 기한 전체를 쓰면
 * 재시도할 시간이 남지 않으므로, 멈춘 시도를 일찍 끊고 남은 기한 안에서 재시도(withRetry)하게 한다.
 * 안쪽에는 시도의 기한을 deadlineAt으로 넘겨 어댑터의 axios timeout도 같은 시각에 끝나게 한다.
 *
 * @param {keyof import('../ports').PORTS} portName
 * @param {object} inner
 * @param {{ provider: 'weather'|'airQuality'|'medical', budgetMs: number, attemptTimeoutMs?: number,
 *           now?: () => number }} options
 */
const withDeadline = (portName, inner, { provider, budgetMs, attemptTimeoutMs, now = Date.now }) =>
  wrapPort(portName, inner, async (call, _arg, options) => {
    const deadlineAt = options.deadlineAt ?? now() + budgetMs;
    const remaining = deadlineAt - now();
    if (remaining <= 0) {
      logger.warn('Provider deadline already passed', { provider });
      throw ProviderUnavailable.of(provider, 'timeout');
    }
    const limitedByAttempt = attemptTimeoutMs > 0 && attemptTimeoutMs < remaining;
    const waitMs = limitedByAttempt ? attemptTimeoutMs : remaining;
    const attemptDeadlineAt = limitedByAttempt ? now() + waitMs : deadlineAt;

    const controller = new AbortController();
    const parent = options.signal;
    const forwardAbort = () => controller.abort(parent.reason);
    if (parent) {
      if (parent.aborted) forwardAbort();
      else parent.addEventListener('abort', forwardAbort, { once: true });
    }

    let timer;
    const expired = new Promise((_, reject) => {
      timer = setTimeout(() => {
        // 먼저 timeout으로 결정한 뒤 끊는다. 끊김에 바로(동기로) 실패하는 안쪽 호출이 경주에서 이기지 않게 한다.
        if (limitedByAttempt) {
          logger.warn('Provider attempt timed out', { provider, attemptTimeoutMs: waitMs });
          reject(attemptTimedOut(provider));
        } else {
          logger.warn('Provider deadline exceeded', { provider, budgetMs: waitMs });
          reject(ProviderUnavailable.of(provider, 'timeout'));
        }
        controller.abort();
      }, waitMs);
    });

    try {
      return await Promise.race([
        call({ ...options, deadlineAt: attemptDeadlineAt, signal: controller.signal }),
        expired,
      ]);
    } finally {
      clearTimeout(timer);
      if (parent) parent.removeEventListener('abort', forwardAbort);
    }
  });

module.exports = { withDeadline };
