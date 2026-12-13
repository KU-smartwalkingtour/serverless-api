/**
 * PORT_CONTRACTS.md 1절 · #49
 * 기존 PATCH /user/password가 쓰는 AUTH_DATA의 비밀번호 행(sort_key PASSWORD_ITEM)을 다룬다.
 * 해시 계산과 비교는 유스케이스가 한다. 이 포트는 해시 문자열만 읽고 쓴다.
 * getHash: 행이 없거나 해시가 비어 있으면 null.
 * updateHash: 기존 동작과 같이 행이 없어도 쓴다(조건 없음).
 * @typedef {Object} PasswordCredentialStore
 * @property {(userId:string) => Promise<string|null>} getHash
 * @property {(input:{userId:string, passwordHash:string, at:string}) => Promise<void>} updateHash
 */
const METHODS = Object.freeze(['getHash', 'updateHash']);
module.exports = { METHODS };
