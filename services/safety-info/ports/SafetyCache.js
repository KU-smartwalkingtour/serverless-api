/**
 * SafetyCache 포트 (PORT_CONTRACTS.md 1절). 외부 정보 응답을 TTL 동안 저장한다(Cache-Aside, D15).
 *
 * | 메서드 | 출력 | 보장 |
 * |---|---|---|
 * | get(key) | 저장한 값 또는 null | 지금 >= expiresAt이면 저장소에 남아 있어도 miss(null) |
 * | put({ key, value, expiresAt }) | void | expiresAt(UTC ISO 8601 문자열)을 검증해 저장. TTL 속성 변환은 어댑터 안에서 |
 *
 * 만료됐지만 아직 지워지지 않은 값을 stale로 쓰는 get(key, { allowStale })는 #64(D16)에서 추가한다.
 *
 * 설계상 이 포트와 DynamoSafetyCache는 data-access Layer에 둔다(P1). Layer(#43)가 생기기 전까지
 * safety-info 함수 번들에 두고, #43에서 옮긴다.
 *
 * @typedef {Object} SafetyCache
 * @property {(key: string) => Promise<any|null>} get
 * @property {(entry: { key: string, value: any, expiresAt: string }) => Promise<void>} put
 */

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

module.exports = { ValidationError, parseExpiresAt, assertKey };
