/** PORT_CONTRACTS.md 1절 · #115 · #47. PATCH는 저장값을 그대로, GET은 기존 기본값을 적용해 반환한다. */
const { ValidationError } = require('./errors');
const { PROFILE_MUTABLE_FIELDS } = require('../ports/UserProfileStore');

/** USER_TABLE에서 프로필 행의 정렬 키. AS-IS register·getProfile과 같다. */
const PROFILE_SORT_KEY = 'USER_INFO_ITEM';

/** create가 저장하는 행 속성. 이 밖의 입력(sort_key, password_hash 등)은 저장하지 않는다. */
const PROFILE_ROW_FIELDS = Object.freeze([
  'email',
  'nickname',
  'is_active',
  'created_at',
  'updated_at',
  'deleted_at',
  'language',
  'distance_unit',
  'is_dark_mode_enabled',
  'allow_location_storage',
]);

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

/** AS-IS login 응답의 user 객체 모양(src/services/authService.js login). */
const accountOf = (row) => ({ id: row.user_id, email: row.email, nickname: row.nickname });

/**
 * create 입력을 USER_TABLE 행으로 바꾼다.
 * 포트 입력({ userId, ... })과 AS-IS register가 쓰던 DB 행({ user_id, sort_key, ... }) 둘 다 받는다.
 * undefined 속성은 저장하지 않는다(DynamoDB 문서 클라이언트가 거부하는 값이다).
 */
const profileRowOf = (input) => {
  if (!input || typeof input !== 'object') throw new ValidationError('profile is required');
  const { userId, user_id } = input;
  if (userId !== undefined && user_id !== undefined && userId !== user_id) {
    throw new ValidationError('userId and user_id must match');
  }
  const id = userId ?? user_id;
  if (typeof id !== 'string' || id === '') throw new ValidationError('userId is required');
  if (input.sort_key !== undefined && input.sort_key !== PROFILE_SORT_KEY) {
    throw new ValidationError(`profile sort_key must be ${PROFILE_SORT_KEY}`);
  }
  const row = { user_id: id, sort_key: PROFILE_SORT_KEY };
  for (const field of PROFILE_ROW_FIELDS) {
    if (input[field] !== undefined) row[field] = structuredClone(input[field]);
  }
  return row;
};

/**
 * update 변경분을 검사하고 undefined를 뺀다. AS-IS updateSettings도 undefined 필드는 바꾸지 않았다.
 * 허용되지 않은 필드가 하나라도 있으면 아무것도 바꾸지 않도록 쓰기 전에 거부한다.
 */
const mutableChangesOf = (changes) => {
  if (!changes || typeof changes !== 'object' || Array.isArray(changes)) {
    throw new ValidationError('profile changes must be an object');
  }
  const notAllowed = Object.keys(changes).filter(
    (field) => !PROFILE_MUTABLE_FIELDS.includes(field),
  );
  if (notAllowed.length > 0) {
    throw new ValidationError(`profile fields not allowed to change: ${notAllowed.join(', ')}`);
  }
  return Object.fromEntries(
    Object.entries(changes)
      .filter(([, value]) => value !== undefined)
      .map(([field, value]) => [field, structuredClone(value)]),
  );
};

module.exports = {
  PROFILE_SORT_KEY,
  PROFILE_ROW_FIELDS,
  settingsOf,
  profileOf,
  accountOf,
  profileRowOf,
  mutableChangesOf,
};
