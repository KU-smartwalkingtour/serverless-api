/** PORT_CONTRACTS.md 1절 · #115 · #47 */
/**
 * UserProfileStore의 가장 단순한 메모리 구현.
 * DynamoUserProfileStore와 같은 USER_TABLE 행 모양으로 저장한다.
 * 돌려주는 객체는 복사본이라 호출자가 고쳐도 저장된 프로필은 바뀌지 않는다.
 */
const { NotFoundError } = require('../../shared/errors');
const {
  accountOf,
  mutableChangesOf,
  profileOf,
  profileRowOf,
  settingsOf,
} = require('../../shared/profile');

class InMemoryUserProfileStore {
  constructor() {
    this.profiles = new Map();
  }

  async get(userId) {
    const stored = this.profiles.get(userId);
    return stored ? profileOf(stored) : null;
  }

  /** EmailIndex처럼 이메일이 같은 첫 행을 돌려준다. AS-IS login과 같이 활성 여부는 보지 않는다. */
  async findByEmail(email) {
    for (const row of this.profiles.values()) {
      if (row.email !== undefined && row.email === email) return accountOf(row);
    }
    return null;
  }

  async create(profile) {
    const row = profileRowOf(profile);
    if (!this.profiles.has(row.user_id)) {
      this.profiles.set(row.user_id, row);
    }
    return this.get(row.user_id);
  }

  async update({ userId, changes, at = new Date().toISOString() }) {
    const allowed = mutableChangesOf(changes);
    const stored = this.profiles.get(userId);
    if (!stored) {
      throw new NotFoundError(`profile ${userId} not found`);
    }
    const updated = { ...stored, ...allowed, updated_at: at };
    this.profiles.set(userId, updated);
    return settingsOf(updated);
  }

  async deactivate({ userId, at }) {
    const stored = this.profiles.get(userId);
    if (!stored) {
      throw new NotFoundError(`profile ${userId} not found`);
    }
    // #59: 이미 탈퇴했으면 처음 시각을 유지한다(재호출 멱등).
    if (stored.is_active === false) {
      return { ...profileOf(stored), is_active: false, deleted_at: stored.deleted_at ?? null };
    }
    const state = { is_active: false, deleted_at: at };
    const updated = { ...stored, ...state };
    this.profiles.set(userId, updated);
    return { ...profileOf(updated), ...state };
  }

  async isWithdrawn(userId) {
    return this.profiles.get(userId)?.is_active === false;
  }
}

module.exports = { InMemoryUserProfileStore };
