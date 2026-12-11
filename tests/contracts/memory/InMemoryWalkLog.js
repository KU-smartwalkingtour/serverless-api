/**
 * WalkLog의 가장 단순한 메모리 구현.
 * 기록 확인·기록 저장·누적 갱신을 await 없이 한 번에 처리하므로 같은 프로세스 안에서는 원자적이다.
 * (DynamoDB 구현은 이것을 조건식이 붙은 트랜잭션으로 지킨다.)
 */
const { ConflictError } = require('../support/errors');

const keyOf = (userId, requestId) => JSON.stringify([userId, requestId]);

const sameContent = (a, b) => a.km === b.km && a.walkedAt === b.walkedAt;

class InMemoryWalkLog {
  constructor() {
    this.walks = new Map();
    this.totals = new Map();
  }

  async recordOnce({ userId, requestId, km, walkedAt }) {
    const key = keyOf(userId, requestId);
    const existing = this.walks.get(key);
    if (existing) {
      if (!sameContent(existing.walk, { km, walkedAt })) {
        throw new ConflictError(`walk ${requestId}: same request id with different content`);
      }
      return structuredClone(existing);
    }

    const totalKm = (this.totals.get(userId) ?? 0) + km;
    const result = { walk: { userId, requestId, km, walkedAt }, totalKm };
    this.totals.set(userId, totalKm);
    this.walks.set(key, result);
    return structuredClone(result);
  }
}

module.exports = { InMemoryWalkLog };
