/**
 * PORT_CONTRACTS.md 1절 · #115 · #47
 * Cognito 신원과 프로필을 분리하고 설정 변경은 허용 필드로 제한한다. Cognito 호출은 이 포트의 책임이 아니다.
 * @typedef {{nickname:string|null, language:string, distance_unit:string,
 * is_dark_mode_enabled:boolean, allow_location_storage:boolean}} Settings
 * @typedef {Settings & {email:string}} Profile
 * @typedef {{id:string, email:string, nickname:string|null}} Account  AS-IS login 응답의 user
 * @typedef {({userId:string}|{user_id:string, sort_key?:'USER_INFO_ITEM'}) & {email?:string,
 * is_active?:boolean, created_at?:string, updated_at?:string, deleted_at?:string|null}
 * & Partial<Settings>} ProfileInput  포트 입력 또는 AS-IS register가 저장하던 DB 행
 * @typedef {Object} UserProfileStore
 * @property {(userId:string) => Promise<Profile|null>} get
 * @property {(email:string) => Promise<Account|null>} findByEmail  기존 EmailIndex로 찾는다
 * @property {(profile:ProfileInput) => Promise<Profile>} create  조건부·멱등. 있으면 덮어쓰지 않는다
 * @property {(input:{userId:string, changes:Partial<Settings>, at?:string}) => Promise<Settings>} update
 * @property {(input:{userId:string, at:string}) => Promise<Profile & {is_active:false,deleted_at:string}>} deactivate
 *   #59 · D12: 이미 탈퇴한 프로필이면 아무것도 바꾸지 않고 처음 deleted_at을 돌려준다(재호출 멱등). 없으면 NotFoundError
 * @property {(userId:string) => Promise<boolean>} isWithdrawn
 *   #59: 프로필이 탈퇴 상태인지(강한 일관성 읽기). 프로필이 없으면 false. 로그인 보정 경로가 쓴다
 */

/**
 * UserProfileStore.update가 바꿀 수 있는 필드.
 * AS-IS PATCH /user/settings(src/services/userService.js updateSettings)가 받는 필드를 그대로 쓴다.
 */
const PROFILE_MUTABLE_FIELDS = Object.freeze([
  'nickname',
  'language',
  'distance_unit',
  'is_dark_mode_enabled',
  'allow_location_storage',
]);

const METHODS = Object.freeze([
  'get',
  'findByEmail',
  'create',
  'update',
  'deactivate',
  'isWithdrawn',
]);
module.exports = { METHODS, PROFILE_MUTABLE_FIELDS };
