/**
 * SafetyCache의 가장 단순한 메모리 구현.
 * 만료된 항목을 지우지 않고 남겨 둔다. DynamoDB TTL이 아직 지우지 않은 상태와 같다.
 * 그래도 get은 만료 시각으로 판단해 miss를 돌려준다.
 */
const { ValidationError } = require('../support/errors');

const ISO_8601_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;

const parseExpiresAt = (expiresAt) => {
  const ms =
    typeof expiresAt === 'string' && ISO_8601_UTC.test(expiresAt) ? Date.parse(expiresAt) : NaN;
  if (!Number.isFinite(ms)) {
    throw new ValidationError(`expiresAt must be a UTC ISO 8601 string: ${String(expiresAt)}`);
  }
  return ms;
};

class InMemorySafetyCache {
  /** @param {{ now?: () => number }} options now: 지금 시각(epoch ms) */
  constructor({ now = Date.now } = {}) {
    this.now = now;
    this.items = new Map();
  }

  async get(key) {
    const item = this.items.get(key);
    if (!item || this.now() >= item.expiresAtMs) {
      return null;
    }
    return structuredClone(item.value);
  }

  async put({ key, value, expiresAt }) {
    const expiresAtMs = parseExpiresAt(expiresAt);
    this.items.set(key, { value: structuredClone(value), expiresAtMs });
  }

  /** 테스트 하네스용: TTL 삭제 전처럼 항목이 남아 있는지 */
  isStored(key) {
    return this.items.has(key);
  }
}

module.exports = { InMemorySafetyCache };
