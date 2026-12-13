/** PORT_CONTRACTS.md 1절 · #115 · #49 */
/**
 * WalkLog의 가장 단순한 메모리 구현.
 * 기록 확인·기록 저장·누적 갱신을 await 없이 한 번에 처리하므로 같은 프로세스 안에서는 원자적이다.
 * (DynamoDB 구현은 이것을 조건식이 붙은 트랜잭션으로 지킨다.)
 *
 * 활동 행(activities: userId → USER_ACTIVITY_ITEM 모양의 행)은 InMemoryUserLocationStore와 함께 쓸 수 있다.
 * DynamoDB에서 위치와 누적 거리가 같은 행에 있기 때문이다.
 */
const { ConflictError } = require('../../shared/errors');
const { requireKm, statsOf, totalKmOf } = require('../../shared/walk');

const keyOf = (userId, requestId) => JSON.stringify([userId, requestId]);

const sameContent = (a, b) => a.km === b.km && a.walkedAt === b.walkedAt;

class InMemoryWalkLog {
  /** @param {{ activities?: Map<string, object> }} options */
  constructor({ activities = new Map() } = {}) {
    this.walks = new Map();
    this.activities = activities;
  }

  async getStats(userId) {
    return statsOf(this.activities.get(userId), userId);
  }

  #add(userId, km, at) {
    const row = this.activities.get(userId);
    const totalKm = totalKmOf(row, userId) + km;
    this.activities.set(userId, {
      ...row,
      user_id: userId,
      total_walk_distance_km: totalKm,
      updated_at: at,
    });
    return totalKm;
  }

  /** #49 임시 메서드: 같은 요청이 다시 와도 매번 더한다(#57에서 제거). */
  async record({ userId, km, at }) {
    requireKm(km);
    return { new_total: this.#add(userId, km, at) };
  }

  async recordOnce({ userId, requestId, km, walkedAt }) {
    requireKm(km);
    const key = keyOf(userId, requestId);
    const existing = this.walks.get(key);
    if (existing) {
      if (!sameContent(existing.walk, { km, walkedAt })) {
        throw new ConflictError(`walk ${requestId}: same request id with different content`);
      }
      return { new_total: existing.totalKm };
    }

    // 재시도는 위에서 반환하므로 마지막으로 반영한 기록의 시각만 남는다.
    const totalKm = this.#add(userId, km, walkedAt);
    this.walks.set(key, { walk: { userId, requestId, km, walkedAt }, totalKm });
    return { new_total: totalKm };
  }
}

module.exports = { InMemoryWalkLog };
