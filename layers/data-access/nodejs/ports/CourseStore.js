/**
 * PORT_CONTRACTS.md 1절 · #115
 * 검색은 전체 페이지를 반환하고 정렬과 제한은 유스케이스에 맡긴다.
 * @typedef {{id:string, name:string|null, provider:string|null, difficulty:string,
 * lengthKm:number, durationMin:number|null, start:{lat:number, lon:number}|null,
 * thumbnailUrl:string|null}} CourseSummary
 * @typedef {{name:string|null, address:string|null, telMain:string|null, telEmergency:string|null,
 * emergencyRoomOpen:boolean|null, operatingHours:Record<string,{start:string|null,end:string|null}>,
 * distanceFromCourseKm:number|null}} MedicalFacility
 * @typedef {CourseSummary & {medicalFacility:MedicalFacility|null}} Course
 * @typedef {Object} CourseStore
 * @property {(id:string) => Promise<Course|null>} findById
 * @property {(ids:string[]) => Promise<Course[]>} findByIds
 * @property {(filter?:{difficulty?:string}) => Promise<CourseSummary[]>} search
 */
const METHODS = Object.freeze(['findById', 'findByIds', 'search']);
module.exports = { METHODS };
