/** PORT_CONTRACTS.md 1절 · #115 */
const {
  parseExpiresAt,
  assertKey,
  readEntry,
  STALE_RETENTION_MS,
} = require('../../ports/SafetyCache');

/**
 * SafetyCache 메모리 구현. 테스트용.
 * 만료 항목을 지우지 않고 남겨 둔다(DynamoDB TTL이 아직 지우지 않은 상태와 같다).
 * 그래도 get은 만료 시각으로 판단해 miss를 주고, allowStale이면 보존 기간(expiresAt + 1일)까지 stale로 준다.
 */
class InMemorySafetyCache {
  /** @param {{ now?: () => number }} options now: 지금 시각(epoch ms) */
  constructor({ now = Date.now } = {}) {
    this.now = now;
    this.items = new Map();
  }

  async get(key, options = {}) {
    assertKey(key);
    const entry = readEntry(this.items.get(key), this.now(), options);
    return entry === null ? null : structuredClone(entry);
  }

  async put({ key, value, expiresAt }) {
    assertKey(key);
    const expiresAtMs = parseExpiresAt(expiresAt);
    this.items.set(key, {
      value: structuredClone(value),
      expiresAtMs,
      deleteAtMs: expiresAtMs + STALE_RETENTION_MS,
    });
  }

  /** 테스트용: TTL 삭제 전처럼 항목이 남아 있는지 */
  isStored(key) {
    return this.items.has(key);
  }
}

module.exports = { InMemorySafetyCache };
