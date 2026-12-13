/** PORT_CONTRACTS.md 1절 · #115 · #49 · #57 */
/**
 * WalkLog의 가장 단순한 메모리 구현.
 * 기록 확인·기록 저장·누적 갱신을 await 없이 한 번에 처리하므로 같은 프로세스 안에서는 원자적이다.
 * (DynamoDB 구현은 이것을 조건식이 붙은 트랜잭션으로 지킨다.)
 *
 * 저장 모양은 DynamoDB와 같다. stats: userId → STATS 항목, walks: [userId, requestId] → WALK# 항목.
 * activities(userId → 옛 USER_ACTIVITY_ITEM 모양의 행)는 InMemoryUserLocationStore와 함께 쓸 수 있다.
 * STATS가 없을 때만 읽고, 걷기 기록이 쓰지는 않는다.
 */
const {
  replayOf,
  requireWalk,
  statsView,
  walkSortKey,
  walkStateOf,
  STATS_SORT_KEY,
} = require('../../shared/walk');

const keyOf = (userId, requestId) => JSON.stringify([userId, requestId]);

class InMemoryWalkLog {
  /** @param {{ activities?: Map<string, object> }} options */
  constructor({ activities = new Map() } = {}) {
    this.walks = new Map();
    this.stats = new Map();
    this.activities = activities;
  }

  #state(userId) {
    return walkStateOf(
      { stats: this.stats.get(userId), legacy: this.activities.get(userId) },
      userId,
    );
  }

  async getStats(userId) {
    return statsView(this.#state(userId), userId);
  }

  async recordOnce(walk) {
    requireWalk(walk);
    const { userId, requestId, km, walkedAt } = walk;
    const existing = this.walks.get(keyOf(userId, requestId));
    if (existing) return replayOf(existing, { requestId, km });

    const state = this.#state(userId);
    const newTotal = state.totalKm + km;
    this.stats.set(userId, {
      user_id: userId,
      sort_key: STATS_SORT_KEY,
      total_walk_distance_km: newTotal,
      last_walked_at: walkedAt,
      version: state.version + 1,
    });
    this.walks.set(keyOf(userId, requestId), {
      user_id: userId,
      sort_key: walkSortKey(requestId),
      request_id: requestId,
      distance_km: km,
      walked_at: walkedAt,
      new_total: newTotal,
    });
    return { new_total: newTotal };
  }
}

module.exports = { InMemoryWalkLog };
