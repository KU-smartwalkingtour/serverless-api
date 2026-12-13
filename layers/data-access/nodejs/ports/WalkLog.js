/**
 * PORT_CONTRACTS.md 1절 · #115 · #49 · #57 (D10, QR2.1)
 * 같은 요청(같은 userId·requestId)은 몇 번을 보내도 한 번만 누적하고, 다시 오면 처음 응답(new_total)을 돌려준다.
 * 같은 requestId에 다른 거리가 오면 ConflictError다. walkedAt은 서버가 받은 시각이라 비교하지 않는다.
 * 기록이 없으면 0 km, 갱신 시각은 null이다. 누적값 속성이 없으면 0이다.
 * 음수·숫자가 아닌 값·명시적 null은 getStats·recordOnce 모두 DataIntegrityError로 거부한다.
 * 더할 거리 km는 0 초과 100 이하만 받는다(ValidationError). 규칙은 shared/walk.js가 두 구현에 공통으로 둔다.
 *
 * #57: 누적값은 USER_COURSE의 STATS 항목에 둔다. STATS가 아직 없으면 USER_TABLE의 옛 활동 행을 읽고,
 * 첫 기록은 그 값에서 이어 더한다(#69의 이전 전후 모두 값이 맞다). 임시 메서드 record는 제거했다.
 *
 * @typedef {{userId:string, requestId:string, km:number, walkedAt:string}} Walk
 * @typedef {Object} WalkLog
 * @property {(walk:Walk) => Promise<{new_total:number}>} recordOnce
 * @property {(userId:string) => Promise<{user_id:string,total_walk_distance_km:number, updated_at:string|null}>} getStats
 */
const METHODS = Object.freeze(['recordOnce', 'getStats']);
module.exports = { METHODS };
