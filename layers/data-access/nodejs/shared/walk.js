/**
 * PORT_CONTRACTS.md 1절 · #49. WalkLog 두 구현이 같은 규칙으로 활동 행의 누적 거리를 해석한다.
 *
 * | 활동 행 | 결과 |
 * |---|---|
 * | 없음, 또는 누적 거리 속성이 없음(위치만 저장) | 0 km. 갱신 시각은 행의 값 또는 null |
 * | 0 이상 유한한 숫자 | 그 값 |
 * | 음수, 숫자가 아닌 값, 명시적 null | DataIntegrityError(조회·쓰기 모두). 원래 값을 0으로 바꾸거나 덮어쓰지 않는다 |
 *
 * 더할 거리(km)는 기존 logWalkSchema와 같이 유한한 양수만 받는다. 포트를 직접 불러도 음수·0을 쓸 수 없다.
 */
const { DataIntegrityError, ValidationError } = require('./errors');

/** USER_TABLE에서 걷기·위치 활동 행의 정렬 키. AS-IS userService와 같다. */
const ACTIVITY_SORT_KEY = 'USER_ACTIVITY_ITEM';

const isValidTotal = (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0;

/**
 * 저장된 누적 거리를 해석한다. 조회(getStats)와 쓰기(record·recordOnce)가 같은 규칙을 쓴다.
 * 속성이 아예 없을 때만 0이다. 명시적 null은 손상으로 본다
 * (DynamoDB에서도 NULL 타입에는 숫자를 더할 수 없어 쓰기 조건이 실패한다).
 */
const totalKmOf = (row, userId) => {
  const value = row?.total_walk_distance_km;
  if (value === undefined) return 0;
  if (!isValidTotal(value)) {
    throw new DataIntegrityError(
      `user ${userId}: total_walk_distance_km is not a non-negative number (${JSON.stringify(value)})`,
    );
  }
  return value;
};

/** 기존 GET /user/stats 응답 모양. */
const statsOf = (row, userId) => ({
  user_id: row?.user_id ?? userId,
  total_walk_distance_km: totalKmOf(row, userId),
  updated_at: row?.updated_at || null,
});

const requireKm = (km) => {
  if (typeof km !== 'number' || !Number.isFinite(km) || km <= 0) {
    throw new ValidationError('km must be a finite positive number');
  }
  return km;
};

module.exports = {
  ACTIVITY_SORT_KEY,
  isValidTotal,
  totalKmOf,
  statsOf,
  requireKm,
};
