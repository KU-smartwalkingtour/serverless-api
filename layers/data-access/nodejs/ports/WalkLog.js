/**
 * PORT_CONTRACTS.md 1절 · #115 · #49
 * 같은 요청은 한 번만 누적한다. 기록이 없으면 0 km, 갱신 시각은 null이다.
 * 누적값 속성이 없으면 0이다. 음수·숫자가 아닌 값·명시적 null은 getStats·record 모두 DataIntegrityError로 거부한다.
 * 더할 거리 km는 유한한 양수만 받는다(ValidationError). 규칙은 shared/walk.js가 두 구현에 공통으로 둔다.
 *
 * record는 #49의 임시 메서드다. 기존 POST /user/stats/walk처럼 활동 행의 누적값을 더하고 new_total을 반환한다.
 * 같은 요청이 두 번 오면 두 번 더한다. #57에서 recordOnce(트랜잭션·멱등)로 바꾸고 제거한다.
 *
 * @typedef {{userId:string, requestId:string, km:number, walkedAt:string}} Walk
 * @typedef {Object} WalkLog
 * @property {(walk:Walk) => Promise<{new_total:number}>} recordOnce
 * @property {(input:{userId:string, km:number, at:string}) => Promise<{new_total:number}>} record
 * @property {(userId:string) => Promise<{user_id:string,total_walk_distance_km:number, updated_at:string|null}>} getStats
 */
const METHODS = Object.freeze(['recordOnce', 'record', 'getStats']);
module.exports = { METHODS };
