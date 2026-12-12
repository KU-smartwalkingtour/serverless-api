/** PORT_CONTRACTS.md 1절 · #115 */
/**
 * UserProfileStore의 가장 단순한 메모리 구현.
 * 돌려주는 객체는 복사본이라 호출자가 고쳐도 저장된 프로필은 바뀌지 않는다.
 */
const { NotFoundError, ValidationError } = require('../../shared/errors');
const { PROFILE_MUTABLE_FIELDS } = require('../../ports/UserProfileStore');

class InMemoryUserProfileStore {
  constructor() {
    this.profiles = new Map();
  }

  async get(userId) {
    const stored = this.profiles.get(userId);
    return stored ? structuredClone(stored) : null;
  }

  async create(profile) {
    if (!this.profiles.has(profile.userId)) {
      this.profiles.set(profile.userId, structuredClone(profile));
    }
    return this.get(profile.userId);
  }

  async update({ userId, changes }) {
    const notAllowed = Object.keys(changes).filter(
      (field) => !PROFILE_MUTABLE_FIELDS.includes(field),
    );
    if (notAllowed.length > 0) {
      throw new ValidationError(`profile fields not allowed to change: ${notAllowed.join(', ')}`);
    }
    const stored = this.profiles.get(userId);
    if (!stored) {
      throw new NotFoundError(`profile ${userId} not found`);
    }
    this.profiles.set(userId, { ...stored, ...structuredClone(changes) });
    return this.get(userId);
  }

  async deactivate({ userId, at }) {
    const stored = this.profiles.get(userId);
    if (!stored) {
      throw new NotFoundError(`profile ${userId} not found`);
    }
    this.profiles.set(userId, { ...stored, isActive: false, deactivatedAt: at });
    return this.get(userId);
  }
}

module.exports = { InMemoryUserProfileStore };
