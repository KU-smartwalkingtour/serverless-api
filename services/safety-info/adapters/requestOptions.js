const { ProviderUnavailable } = require('../ports/ProviderUnavailable');

/**
 * Provider 호출 옵션({ deadlineAt, signal })을 axios 요청 설정으로 바꾼다.
 * 외부 호출은 요청 기한의 남은 시간만큼만 timeout으로 쓴다(P4 2절).
 * 기한이 이미 지났으면 호출하지 않고 ProviderUnavailable(timeout)을 던진다.
 *
 * @param {'weather'|'airQuality'|'medical'} provider
 * @param {object} params
 * @param {{ deadlineAt?: number, signal?: AbortSignal }} [options]
 * @param {() => number} [now]
 */
const requestConfig = (provider, params, options = {}, now = Date.now) => {
  const config = { params };
  if (options.deadlineAt !== undefined) {
    const remaining = options.deadlineAt - now();
    if (remaining <= 0) throw ProviderUnavailable.of(provider, 'timeout');
    config.timeout = remaining;
  }
  if (options.signal) config.signal = options.signal;
  return config;
};

module.exports = { requestConfig };
