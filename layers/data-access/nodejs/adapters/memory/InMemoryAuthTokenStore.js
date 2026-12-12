/** PORT_CONTRACTS.md 1절 · #49 */
/** AuthTokenStore의 메모리 구현. tokens: AUTH_DATA의 TOKEN# 행 모양 배열. */
class InMemoryAuthTokenStore {
  /** @param {{ tokens?: Array<{user_id:string, sort_key:string, revoked_at?:string}> }} options */
  constructor({ tokens = [] } = {}) {
    this.tokens = tokens.map((token) => structuredClone(token));
  }

  async revokeAll({ userId, at }) {
    let revoked = 0;
    for (const token of this.tokens) {
      if (
        token.user_id === userId &&
        token.sort_key.startsWith('TOKEN#') &&
        token.revoked_at === undefined
      ) {
        token.revoked_at = at;
        revoked += 1;
      }
    }
    return { revoked };
  }

  /** 테스트용: 사용자의 토큰 행 복사본. */
  tokensOf(userId) {
    return this.tokens.filter((token) => token.user_id === userId).map((t) => structuredClone(t));
  }
}

module.exports = { InMemoryAuthTokenStore };
