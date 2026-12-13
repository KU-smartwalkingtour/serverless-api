/**
 * PORT_CONTRACTS.md 1절 · #115, #46, #49
 * 목록 커서는 불투명하며 개수는 페이지 제한 없이 사용자별로 집계한다.
 * 쓰기 결과(created, removed)는 조건부 쓰기의 실제 결과다. 미리 읽어 추측하지 않는다.
 * 시각은 Date#toISOString() 형식으로 정규화해 저장하며, 해석할 수 없으면 ValidationError다.
 * @typedef {{userId:string, limit?:number, cursor?:string}} ListQuery
 * @typedef {{course_id:string, saved_at:string}} Saved
 * @typedef {{course_id:string, viewed_at:string, updated_at:string}} Recent
 * @typedef {Object} UserCourseStore
 * @property {(input:{userId:string, courseId:string, savedAt:string}) => Promise<{created:boolean}>} save
 *   SAVED가 없을 때만 만든다. 이미 있으면 최초 saved_at을 유지하고 created:false.
 * @property {(input:{userId:string, courseId:string}) => Promise<{removed:boolean}>} remove
 * @property {(input:{userId:string, courseId:string, viewedAt:string, returnRecord?:boolean}) => Promise<{created:boolean, viewed_at:string, updated_at:string} | {created:boolean, updated:boolean}>} recordRecent
 *   사용자·코스별 RECENT 하나. 최초 viewed_at 유지, 더 늦은 시각일 때만 updated_at 갱신.
 *   returnRecord(기본 true): 반환한 viewed_at·updated_at은 이 호출 직후 저장된 행의 값이다(#49).
 *   목록 인덱스를 다시 읽어 추측하지 않는다.
 *   returnRecord:false(#55 · D13): 저장된 시각을 읽지 않고 { created, updated }만 돌려준다.
 *   created는 새 행을 만들었는지, updated는 이 호출이 행을 바꿨는지다(같거나 이른 시각이면 둘 다 false).
 *   DynamoDB 구현은 조건부 UpdateItem 한 번으로 끝나 GetItem 권한이 필요 없다.
 * @property {(input:{userId:string, courseId:string}) => Promise<{removed:boolean}>} removeRecent
 * @property {(input:ListQuery) => Promise<{items:Saved[], nextCursor?:string}>} listSaved
 * @property {(input:ListQuery) => Promise<{items:Recent[], nextCursor?:string}>} listRecent
 * @property {(input:{userId:string}) => Promise<{saved_courses_count:number, recent_courses_count:number}>} getCounts
 * @property {(input:{userId:string}) => Promise<{removed:number}>} removeAllForUser
 *   #59 · D12(P3 3절 1단계): 회원 탈퇴의 데이터 정리. 이 사용자의 USER_COURSE 행(SAVED#, RECENT#, WALK#, STATS)을
 *   모두 지운다. 지울 행이 없어도 성공이다(재호출 멱등). 다른 사용자의 행은 건드리지 않는다.
 *   끝까지 지우지 못하면 오류를 던지고, 다시 부르면 남은 행부터 지운다.
 */
const METHODS = Object.freeze([
  'save',
  'remove',
  'recordRecent',
  'removeRecent',
  'listSaved',
  'listRecent',
  'getCounts',
  'removeAllForUser',
]);
module.exports = { METHODS };
