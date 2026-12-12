/** PORT_CONTRACTS.md 1절 · #115. PATCH는 저장값을 그대로, GET은 기존 기본값을 적용해 반환한다. */
const settingsOf = ({
  nickname,
  language,
  distance_unit,
  is_dark_mode_enabled,
  allow_location_storage,
}) => ({
  nickname,
  language,
  distance_unit,
  is_dark_mode_enabled,
  allow_location_storage,
});

const profileOf = (row) => ({
  email: row.email,
  nickname: row.nickname,
  language: row.language || 'ko',
  distance_unit: row.distance_unit || 'km',
  is_dark_mode_enabled: row.is_dark_mode_enabled || false,
  allow_location_storage: row.allow_location_storage || false,
});

module.exports = { settingsOf, profileOf };
