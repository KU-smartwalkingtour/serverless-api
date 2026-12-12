/** PORT_CONTRACTS.md 1절 · #49 */
/** PasswordCredentialStore의 메모리 구현. hashes: userId → bcrypt 해시. */
class InMemoryPasswordCredentialStore {
  /** @param {{ hashes?: Record<string, string> }} options */
  constructor({ hashes = {} } = {}) {
    this.rows = new Map(
      Object.entries(hashes).map(([userId, passwordHash]) => [userId, { passwordHash }]),
    );
  }

  async getHash(userId) {
    return this.rows.get(userId)?.passwordHash || null;
  }

  async updateHash({ userId, passwordHash, at }) {
    this.rows.set(userId, { ...this.rows.get(userId), passwordHash, updatedAt: at });
  }
}

module.exports = { InMemoryPasswordCredentialStore };
