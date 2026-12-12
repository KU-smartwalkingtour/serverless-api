/**
 * PORT_CONTRACTS.md 1절 · #115
 * Cognito 신원과 프로필을 분리하고 설정 변경은 허용 필드로 제한한다.
 * @typedef {{nickname:string|null, language:string, distanceUnit:string,
 * isDarkModeEnabled:boolean, allowLocationStorage:boolean}} Settings
 * @typedef {Settings & {userId:string, email:string, isActive:boolean,
 * createdAt:string, deactivatedAt?:string}} Profile
 * @typedef {Object} UserProfileStore
 * @property {(userId:string) => Promise<Profile|null>} get
 * @property {(profile:Profile) => Promise<Profile>} create
 * @property {(input:{userId:string, changes:Partial<Settings>}) => Promise<Profile>} update
 * @property {(input:{userId:string, at:string}) => Promise<Profile>} deactivate
 */

/**
 * UserProfileStore.update가 바꿀 수 있는 필드.
 * AS-IS PATCH /user/settings(src/services/userService.js updateSettings)가 받는 필드를 업무 이름으로 옮겼다.
 */
const PROFILE_MUTABLE_FIELDS = Object.freeze([
  'nickname',
  'language',
  'distanceUnit',
  'isDarkModeEnabled',
  'allowLocationStorage',
]);

const METHODS = Object.freeze(['get', 'create', 'update', 'deactivate']);
module.exports = { METHODS, PROFILE_MUTABLE_FIELDS };
