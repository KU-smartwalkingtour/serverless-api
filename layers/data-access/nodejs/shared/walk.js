/**
 * PORT_CONTRACTS.md 1절 · #49 · #57. WalkLog 두 구현이 같은 규칙으로 누적 거리와 걷기 기록을 해석한다.
 *
 * 저장 위치(#57, P3 1절): 누적 거리는 USER_COURSE의 STATS 항목, 걷기 한 번은 같은 파티션의 WALK#<requestId> 항목이다.
 * 둘이 같은 테이블이라 한 트랜잭션으로 쓴다. 옛 누적값은 USER_TABLE의 활동 행(USER_ACTIVITY_ITEM)에 있다.
 *
 * | STATS 항목 | 옛 활동 행 | 누적 거리 |
 * |---|---|---|
 * | 있음 | (보지 않음) | STATS 값. 갱신 시각은 마지막 걷기 시각 |
 * | 없음 | 없음, 또는 누적 거리 속성이 없음(위치만 저장) | 0 km. 갱신 시각은 행의 값 또는 null |
 * | 없음 | 0 이상 유한한 숫자 | 그 값. 첫 기록은 이 값에서 이어 더해 STATS를 만든다(#69 이전 전에도 값이 맞다) |
 * | 음수, 숫자가 아닌 값, 명시적 null | | DataIntegrityError(조회·쓰기 모두). 원래 값을 0으로 바꾸거나 덮어쓰지 않는다 |
 *
 * 더할 거리(km)는 0 초과 100 이하 유한한 숫자만 받는다(P3 1절 도메인 규칙). 포트를 직접 불러도 범위 밖을 쓸 수 없다.
 * 같은 requestId의 재전송은 거리가 같으면 같은 요청이다. walkedAt은 서버가 받은 시각이라 재전송마다 달라
 * 비교하지 않고, 처음 기록한 시각을 남긴다.
 */
const { ConflictError, DataIntegrityError, ValidationError } = require('./errors');

/** USER_TABLE에서 걷기·위치 활동 행의 정렬 키. AS-IS userService와 같다. */
const ACTIVITY_SORT_KEY = 'USER_ACTIVITY_ITEM';
/** USER_COURSE에서 누적 거리 항목의 정렬 키. */
const STATS_SORT_KEY = 'STATS';
/** USER_COURSE에서 걷기 한 번(멱등 기록)의 정렬 키 접두어. */
const WALK_PREFIX = 'WALK#';
const walkSortKey = (requestId) => `${WALK_PREFIX}${requestId}`;

/** 한 번에 기록할 수 있는 최대 거리(km). */
const MAX_WALK_KM = 100;
/** requestId(Idempotency-Key) 최대 길이. UUID는 36자다. */
const MAX_REQUEST_ID_LENGTH = 128;

const isValidTotal = (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0;

/**
 * 저장된 누적 거리를 해석한다. 조회(getStats)와 쓰기(recordOnce)가 같은 규칙을 쓴다.
 * 속성이 아예 없을 때만 0이다. 명시적 null은 손상으로 본다.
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

/** STATS 항목의 낙관적 잠금 번호. 없으면 0, 있으면 0 이상 정수여야 한다. */
const versionOf = (statsRow, userId) => {
  const value = statsRow?.version;
  if (value === undefined) return 0;
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new DataIntegrityError(
      `user ${userId}: STATS version is invalid (${JSON.stringify(value)})`,
    );
  }
  return value;
};

/**
 * 현재 누적 상태. STATS가 있으면 그것을, 없으면 옛 활동 행을 읽는다.
 * versioned는 STATS에 version 속성이 있는지다. 손으로 옮긴 STATS(#69)에는 없을 수 있다.
 * @returns {{ totalKm:number, updatedAt:string|null, version:number, exists:boolean, versioned:boolean }}
 */
const walkStateOf = ({ stats, legacy }, userId) =>
  stats
    ? {
        totalKm: totalKmOf(stats, userId),
        updatedAt: stats.last_walked_at || null,
        version: versionOf(stats, userId),
        exists: true,
        versioned: stats.version !== undefined,
      }
    : {
        totalKm: totalKmOf(legacy, userId),
        updatedAt: legacy?.updated_at || null,
        version: 0,
        exists: false,
        versioned: false,
      };

/** 기존 GET /user/stats 응답 모양. */
const statsView = (state, userId) => ({
  user_id: userId,
  total_walk_distance_km: state.totalKm,
  updated_at: state.updatedAt,
});

/** 저장된 WALK# 항목과 재전송을 비교한다. 거리가 다르면 같은 키를 다른 걷기에 다시 쓴 것이다. */
const replayOf = (walkRow, { requestId, km }) => {
  if (walkRow.distance_km !== km) {
    throw new ConflictError(`walk ${requestId}: same request id with a different distance`);
  }
  if (!isValidTotal(walkRow.new_total)) {
    throw new DataIntegrityError(
      `walk ${requestId}: stored new_total is invalid (${JSON.stringify(walkRow.new_total)})`,
    );
  }
  return { new_total: walkRow.new_total };
};

const requireKm = (km) => {
  if (typeof km !== 'number' || !Number.isFinite(km) || km <= 0 || km > MAX_WALK_KM) {
    throw new ValidationError(`km must be a finite number in (0, ${MAX_WALK_KM}]`);
  }
  return km;
};

const requireRequestId = (requestId) => {
  if (
    typeof requestId !== 'string' ||
    requestId.length === 0 ||
    requestId.length > MAX_REQUEST_ID_LENGTH
  ) {
    throw new ValidationError(
      `requestId must be a string of 1..${MAX_REQUEST_ID_LENGTH} characters`,
    );
  }
  return requestId;
};

const requireWalkedAt = (walkedAt) => {
  if (typeof walkedAt !== 'string' || Number.isNaN(Date.parse(walkedAt))) {
    throw new ValidationError('walkedAt must be an ISO-8601 time string');
  }
  return walkedAt;
};

/** recordOnce 입력 검사. 쓰기 전에 모든 검사를 끝낸다. */
const requireWalk = ({ userId, requestId, km, walkedAt }) => {
  if (typeof userId !== 'string' || userId.length === 0) {
    throw new ValidationError('userId is required');
  }
  requireRequestId(requestId);
  requireKm(km);
  requireWalkedAt(walkedAt);
};

module.exports = {
  ACTIVITY_SORT_KEY,
  STATS_SORT_KEY,
  WALK_PREFIX,
  MAX_WALK_KM,
  MAX_REQUEST_ID_LENGTH,
  walkSortKey,
  isValidTotal,
  totalKmOf,
  walkStateOf,
  statsView,
  replayOf,
  requireKm,
  requireRequestId,
  requireWalk,
};
