/**
 * PORT_CONTRACTS.md 1절 · #115
 * 경로 파일의 저장 형식을 숨기고 소수점 여섯 자리로 반올림해 순서대로 좌표를 반환한다.
 * @typedef {Object} GpxStore
 * @property {(courseId:string) => Promise<Array<{lat:number, lon:number}>|null>} getCoordinates
 */
const METHODS = Object.freeze(['getCoordinates']);
module.exports = { METHODS };
