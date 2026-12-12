/**
 * PORT_CONTRACTS.md 1절 · #115
 * 같은 요청은 한 번만 누적한다. 기록이 없으면 0 km, 갱신 시각은 null이다.
 * @typedef {{userId:string, requestId:string, km:number, walkedAt:string}} Walk
 * @typedef {Object} WalkLog
 * @property {(walk:Walk) => Promise<{walk:Walk, totalKm:number}>} recordOnce
 * @property {(userId:string) => Promise<{totalKm:number, updatedAt:string|null}>} getStats
 */
const METHODS = Object.freeze(['recordOnce', 'getStats']);
module.exports = { METHODS };
