const { logger } = require('../../../src/utils/logger');
const { ProviderUnavailable } = require('../ports/ProviderUnavailable');
const { wrapPort } = require('./wrapPort');

/**
 * Circuit Breaker 상태. 연속 failureThreshold번 실패하면 openMs 동안 호출을 막는다(open).
 * openMs가 지나면 한 번만 시험 호출을 보낸다(half_open). 성공하면 닫고, 실패하면 다시 연다.
 *
 * 상태는 Lambda 실행 환경 메모리에 있다. 인스턴스마다 따로 동작한다(P4 5절 Trade-off).
 */
class CircuitBreaker {
  /** @param {{ failureThreshold: number, openMs: number, now?: () => number }} options */
  constructor({ failureThreshold, openMs, now = Date.now }) {
    this.failureThreshold = failureThreshold;
    this.openMs = openMs;
    this.now = now;
    this.reset();
  }

  reset() {
    this.state = 'closed';
    this.failures = 0;
    this.openedAt = 0;
    this.probing = false;
  }

  /** 지금 호출해도 되는지. half_open에서는 시험 호출 하나만 허용한다. */
  tryAcquire() {
    if (this.state === 'open') {
      if (this.now() - this.openedAt < this.openMs) return false;
      this.state = 'half_open';
      this.probing = false;
    }
    if (this.state === 'half_open') {
      if (this.probing) return false;
      this.probing = true;
    }
    return true;
  }

  onSuccess() {
    this.reset();
  }

  onFailure() {
    if (this.state === 'half_open') {
      this.open();
      return;
    }
    this.failures += 1;
    if (this.failures >= this.failureThreshold) this.open();
  }

  open() {
    this.state = 'open';
    this.openedAt = this.now();
    this.probing = false;
  }
}

/**
 * Circuit Breaker 래퍼. 차단 중이면 외부를 부르지 않고 바로 ProviderUnavailable(circuit_open)을 던진다.
 * 안쪽 호출의 실패(기한 초과 포함)는 모두 연속 실패로 센다. 자료 없음(null, 빈 목록)은 성공이다.
 *
 * @param {keyof import('../ports').PORTS} portName
 * @param {object} inner
 * @param {{ provider: 'weather'|'airQuality'|'medical', breaker: CircuitBreaker }} options
 */
const withCircuitBreaker = (portName, inner, { provider, breaker }) =>
  wrapPort(portName, inner, async (call, _arg, options) => {
    if (!breaker.tryAcquire()) {
      logger.warn('Provider circuit open: call skipped', { provider });
      throw ProviderUnavailable.of(provider, 'circuit_open');
    }
    try {
      const result = await call(options);
      breaker.onSuccess();
      return result;
    } catch (error) {
      breaker.onFailure();
      if (breaker.state === 'open') {
        logger.warn('Provider circuit opened', { provider, failures: breaker.failures });
      }
      throw error;
    }
  });

module.exports = { CircuitBreaker, withCircuitBreaker };
