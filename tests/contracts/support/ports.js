/**
 * 포트 계약에 들어가는 상수. 계약 테스트와 구현이 같은 값을 본다.
 * #43에서 Layer를 만들 때 ports/로 옮긴다.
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

module.exports = { PROFILE_MUTABLE_FIELDS };
