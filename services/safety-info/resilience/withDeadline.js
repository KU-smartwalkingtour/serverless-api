const { logger } = require('../../../src/utils/logger');
const { ProviderUnavailable } = require('../ports/ProviderUnavailable');
const { wrapPort } = require('./wrapPort');

/**
 * 요청 기한 래퍼(가장 안쪽). 기한(options.deadlineAt, 없으면 지금 + budgetMs)까지 답이 없으면
 * 안쪽 호출을 AbortSignal로 끊고 ProviderUnavailable(timeout)을 던진다.
 * 어댑터는 같은 deadlineAt으로 axios timeout을 정하므로 외부 호출도 기한 안에서 끝난다.
 *
 * @param {keyof import('../ports').PORTS} portName
 * @param {object} inner
 * @param {{ provider: 'weather'|'airQuality'|'medical', budgetMs: number, now?: () => number }} options
 */
const withDeadline = (portName, inner, { provider, budgetMs, now = Date.now }) =>
  wrapPort(portName, inner, async (call, _arg, options) => {
    const deadlineAt = options.deadlineAt ?? now() + budgetMs;
    const remaining = deadlineAt - now();
    if (remaining <= 0) {
      logger.warn('Provider deadline already passed', { provider });
      throw ProviderUnavailable.of(provider, 'timeout');
    }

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
        logger.warn('Provider deadline exceeded', { provider, budgetMs: remaining });
        controller.abort();
        reject(ProviderUnavailable.of(provider, 'timeout'));
      }, remaining);
    });

    try {
      return await Promise.race([
        call({ ...options, deadlineAt, signal: controller.signal }),
        expired,
      ]);
    } finally {
      clearTimeout(timer);
      if (parent) parent.removeEventListener('abort', forwardAbort);
    }
  });

module.exports = { withDeadline };
