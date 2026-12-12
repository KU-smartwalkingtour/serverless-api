/** PORT_CONTRACTS.md 1절 · #115 */
/**
 * UserProfileStore의 가장 단순한 메모리 구현.
 * 돌려주는 객체는 복사본이라 호출자가 고쳐도 저장된 프로필은 바뀌지 않는다.
 */
const { NotFoundError, ValidationError } = require('../../shared/errors');
const { PROFILE_MUTABLE_FIELDS } = require('../../ports/UserProfileStore');
const { profileOf, settingsOf } = require('../../shared/profile');

// 기존 호출자가 넘기는 입력 이름도 계속 받는다.
const aliases = new Map([
  ['isActive', 'is_active'],
  ['createdAt', 'created_at'],
  ['deactivatedAt', 'deleted_at'],
  ['distanceUnit', 'distance_unit'],
  ['isDarkModeEnabled', 'is_dark_mode_enabled'],
  ['allowLocationStorage', 'allow_location_storage'],
]);
const normalize = (input) =>
  Object.fromEntries(Object.entries(input).map(([key, value]) => [aliases.get(key) ?? key, value]));

class InMemoryUserProfileStore {
  constructor() {
    this.profiles = new Map();
  }

  async get(userId) {
    const stored = this.profiles.get(userId);
    return stored ? profileOf(stored) : null;
  }

  async create(profile) {
    if (!this.profiles.has(profile.userId)) {
      this.profiles.set(profile.userId, normalize(structuredClone(profile)));
    }
    return this.get(profile.userId);
  }

  async update({ userId, changes }) {
    const fields = normalize(changes);
    const notAllowed = Object.keys(fields).filter(
      (field) => !PROFILE_MUTABLE_FIELDS.includes(field),
    );
    if (notAllowed.length > 0) {
      throw new ValidationError(`profile fields not allowed to change: ${notAllowed.join(', ')}`);
    }
    const stored = this.profiles.get(userId);
    if (!stored) {
      throw new NotFoundError(`profile ${userId} not found`);
    }
    const updated = { ...stored, ...structuredClone(fields) };
    this.profiles.set(userId, updated);
    return settingsOf(updated);
  }

  async deactivate({ userId, at }) {
    const stored = this.profiles.get(userId);
    if (!stored) {
      throw new NotFoundError(`profile ${userId} not found`);
    }
    const state = { is_active: false, deleted_at: at };
    this.profiles.set(userId, { ...stored, ...state });
    return { ...profileOf(stored), ...state };
  }
}

module.exports = { InMemoryUserProfileStore };
