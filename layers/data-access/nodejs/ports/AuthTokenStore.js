/**
 * PORT_CONTRACTS.md 1절 · #49
 * 기존 AUTH_DATA 테이블의 토큰 행(sort_key TOKEN#...)을 다룬다. 탈퇴 유스케이스가 프로필 비활성화 뒤에 부른다.
 * revokeAll은 아직 폐기되지 않은 토큰에만 revoked_at을 쓰고, 이미 폐기된 토큰의 시각은 바꾸지 않는다.
 * @typedef {Object} AuthTokenStore
 * @property {(input:{userId:string, at:string}) => Promise<{revoked:number}>} revokeAll
 */
const METHODS = Object.freeze(['revokeAll']);
module.exports = { METHODS };
