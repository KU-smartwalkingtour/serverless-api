/**
 * #58 · D11(P3 2절): 새 프로필 행. 가입 확인 트리거와 로그인·프로필 조회 보정 경로가 같은 값을 쓴다.
 * 기본값은 AS-IS register(src/services/authService.js)가 저장하던 값과 같다.
 *
 * @param {{ userId: string, email: string, nickname?: string|null }} identity Cognito 신원
 * @param {string} at 생성 시각(ISO 8601)
 */
const newProfile = ({ userId, email, nickname }, at) => ({
  userId,
  email,
  nickname: nickname || null,
  is_active: true,
  created_at: at,
  updated_at: at,
  deleted_at: null,
  language: 'ko',
  distance_unit: 'km',
  is_dark_mode_enabled: false,
  allow_location_storage: false,
});

module.exports = { newProfile };
