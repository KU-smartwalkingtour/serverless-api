/**
 * SafetyCache 포트 (PORT_CONTRACTS.md 1절, P4 2.1절). 외부 정보 응답을 TTL 동안 저장한다(Cache-Aside, D15).
 *
 * | 메서드 | 출력 | 보장 |
 * |---|---|---|
 * | get(key) | 저장한 값 또는 null | 지금 >= expiresAt이면 저장소에 남아 있어도 miss(null) |
 * | get(key, { allowStale: true }) | { value, expiresAt, stale } 또는 null | 만료됐어도 보존 기간(expiresAt + 1일) 안이면 stale: true로 준다. 보존 기간이 지나면 null (#64, D16) |
 * | put({ key, value, expiresAt }) | void | expiresAt(UTC ISO 8601 문자열)을 검증해 저장. 실제 삭제 시각(TTL 속성)은 expiresAt + 1일로 어댑터가 정한다 |
 *
 * 설계상 이 포트와 DynamoSafetyCache는 data-access Layer에 둔다(P1). Layer(#43)가 생기기 전까지
 * safety-info 함수 번들에 두고, #43에서 옮긴다.
 *
 * @typedef {Object} SafetyCacheEntry
 * @property {any} value
 * @property {string} expiresAt UTC ISO 8601
 * @property {boolean} stale 지금 >= expiresAt
 *
 * @typedef {Object} SafetyCache
 * @property {(key: string, options?: { allowStale?: boolean }) => Promise<any|SafetyCacheEntry|null>} get
 * @property {(entry: { key: string, value: any, expiresAt: string }) => Promise<void>} put
 */

/** 만료 뒤에도 stale로 쓸 수 있게 남겨 두는 기간. 이 기간이 지나면 DynamoDB TTL이 지운다(P4 2.1). */
const STALE_RETENTION_MS = 24 * 60 * 60 * 1000;

class ValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ValidationError';
  }
}

const ISO_8601_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;

/**
 * expiresAt을 검증해 epoch ms로 바꾼다. UTC ISO 8601 문자열만 받는다.
 * @returns {number}
 */
const parseExpiresAt = (expiresAt) => {
  const ms =
    typeof expiresAt === 'string' && ISO_8601_UTC.test(expiresAt) ? Date.parse(expiresAt) : NaN;
  if (!Number.isFinite(ms)) {
    throw new ValidationError(`expiresAt must be a UTC ISO 8601 string: ${String(expiresAt)}`);
  }
  return ms;
};

const assertKey = (key) => {
  if (typeof key !== 'string' || key.length === 0) {
    throw new ValidationError('key must be a non-empty string');
  }
};

/**
 * 두 어댑터가 같은 규칙으로 get 결과를 만든다.
 * @param {{ value: any, expiresAtMs: number, deleteAtMs: number }|null} item 저장소에서 읽은 항목
 * @param {number} nowMs
 * @param {{ allowStale?: boolean }} options
 */
const readEntry = (item, nowMs, { allowStale = false } = {}) => {
  if (!item || !Number.isFinite(item.expiresAtMs)) return null;
  const stale = nowMs >= item.expiresAtMs;
  if (!allowStale) return stale ? null : item.value;
  // 보존 기간이 지났으면 DynamoDB TTL이 아직 지우지 않았어도 없는 것으로 본다
  if (!Number.isFinite(item.deleteAtMs) || nowMs >= item.deleteAtMs) return null;
  return { value: item.value, expiresAt: new Date(item.expiresAtMs).toISOString(), stale };
};

module.exports = { ValidationError, parseExpiresAt, assertKey, readEntry, STALE_RETENTION_MS };
