/**
 * PORT_CONTRACTS.md 1절 · #115
 * 검색은 전체 페이지를 반환하고 정렬과 제한은 유스케이스에 맡긴다.
 * 코스 목록의 선택 속성과 값 타입은 원본 그대로 유지한다.
 * @typedef {{course_id:string, course_name?:string, provider?:string, course_difficulty?:string,
 * course_length?:number|string|null, course_duration?:number|string|null,
 * start_lat?:number|string|null, start_lon?:number|string|null, thumbnail_url?:string|null,
 * MedicalFacility?:object|null} & Record<string,unknown>} Course
 * @typedef {Object} CourseStore
 * @property {(id:string) => Promise<Course|null>} findById
 * @property {(ids:string[]) => Promise<Course[]>} findByIds
 * @property {(filter?:{difficulty?:string}) => Promise<Course[]>} search
 */
const METHODS = Object.freeze(['findById', 'findByIds', 'search']);
module.exports = { METHODS };
