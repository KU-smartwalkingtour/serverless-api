/** PORT_CONTRACTS.md 1절 · #115 */
/**
 * WalkLog의 가장 단순한 메모리 구현.
 * 기록 확인·기록 저장·누적 갱신을 await 없이 한 번에 처리하므로 같은 프로세스 안에서는 원자적이다.
 * (DynamoDB 구현은 이것을 조건식이 붙은 트랜잭션으로 지킨다.)
 */
const { ConflictError } = require('../../shared/errors');

const keyOf = (userId, requestId) => JSON.stringify([userId, requestId]);

const sameContent = (a, b) => a.km === b.km && a.walkedAt === b.walkedAt;

class InMemoryWalkLog {
  constructor() {
    this.walks = new Map();
    this.totals = new Map();
  }

  async getStats(userId) {
    const stats = this.totals.get(userId);
    return {
      user_id: userId,
      total_walk_distance_km: stats?.totalKm ?? 0,
      updated_at: stats?.updatedAt ?? null,
    };
  }

  async recordOnce({ userId, requestId, km, walkedAt }) {
    const key = keyOf(userId, requestId);
    const existing = this.walks.get(key);
    if (existing) {
      if (!sameContent(existing.walk, { km, walkedAt })) {
        throw new ConflictError(`walk ${requestId}: same request id with different content`);
      }
      return { new_total: existing.totalKm };
    }

    const totalKm = (this.totals.get(userId)?.totalKm ?? 0) + km;
    const result = { walk: { userId, requestId, km, walkedAt }, totalKm };
    // 재시도는 위에서 반환하므로 마지막으로 반영한 기록의 시각만 남는다.
    this.totals.set(userId, { totalKm, updatedAt: walkedAt });
    this.walks.set(key, result);
    return { new_total: totalKm };
  }
}

module.exports = { InMemoryWalkLog };
