/**
 * PORT_CONTRACTS.md 1절 · #115
 * 목록 커서는 불투명하며 개수는 페이지 제한 없이 사용자별로 집계한다.
 * @typedef {{userId:string, limit?:number, cursor?:string}} ListQuery
 * @typedef {{courseId:string, savedAt:string}} Saved
 * @typedef {{courseId:string, viewedAt:string, updatedAt:string}} Recent
 * @typedef {Object} UserCourseStore
 * @property {(input:{userId:string, courseId:string, savedAt:string}) => Promise<void>} save
 * @property {(input:{userId:string, courseId:string}) => Promise<void>} remove
 * @property {(input:{userId:string, courseId:string, viewedAt:string}) => Promise<void>} recordRecent
 * @property {(input:ListQuery) => Promise<{items:Saved[], nextCursor?:string}>} listSaved
 * @property {(input:ListQuery) => Promise<{items:Recent[], nextCursor?:string}>} listRecent
 * @property {(input:{userId:string}) => Promise<{savedCount:number, recentCount:number}>} getCounts
 */
const METHODS = Object.freeze([
  'save',
  'remove',
  'recordRecent',
  'listSaved',
  'listRecent',
  'getCounts',
]);
module.exports = { METHODS };
