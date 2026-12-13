/**
 * PORT_CONTRACTS.md 1절 · #49
 * 사용자의 마지막 위치를 저장한다. 기존 PUT /user/coordinates와 같이 활동 행(USER_ACTIVITY_ITEM)에
 * 위도·경도·갱신 시각을 쓰며, 행이 없으면 만든다. 누적 걷기 거리는 바꾸지 않는다.
 * @typedef {Object} UserLocationStore
 * @property {(input:{userId:string, latitude:number, longitude:number, at:string}) => Promise<void>} updateCoordinates
 */
const METHODS = Object.freeze(['updateCoordinates']);
module.exports = { METHODS };
