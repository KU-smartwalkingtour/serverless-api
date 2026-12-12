/**
 * PORT_CONTRACTS.md 1절 · #115
 * Cognito 신원과 프로필을 분리하고 설정 변경은 허용 필드로 제한한다.
 * @typedef {{nickname:string|null, language:string, distance_unit:string,
 * is_dark_mode_enabled:boolean, allow_location_storage:boolean}} Settings
 * @typedef {Settings & {email:string}} Profile
 * @typedef {{distanceUnit:string,isDarkModeEnabled:boolean,allowLocationStorage:boolean}} LegacySettings
 * @typedef {{userId:string,email:string,isActive?:boolean,createdAt?:string} & Partial<Settings & LegacySettings>} ProfileInput
 * @typedef {Object} UserProfileStore
 * @property {(userId:string) => Promise<Profile|null>} get
 * @property {(profile:ProfileInput) => Promise<Profile>} create
 * @property {(input:{userId:string, changes:Partial<Settings & LegacySettings>}) => Promise<Settings>} update
 * @property {(input:{userId:string, at:string}) => Promise<Profile & {is_active:false,deleted_at:string}>} deactivate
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

const METHODS = Object.freeze(['get', 'create', 'update', 'deactivate']);
module.exports = { METHODS, PROFILE_MUTABLE_FIELDS };
