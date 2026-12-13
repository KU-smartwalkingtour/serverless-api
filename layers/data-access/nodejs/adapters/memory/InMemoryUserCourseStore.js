/** PORT_CONTRACTS.md 1절 · #115, #46 */
/**
 * UserCourseStore의 메모리 구현.
 * 목록은 (기록 시각 내림차순, 코스 ID 오름차순)으로 정렬하고, 커서는 마지막으로 돌려준 항목의 위치다.
 * 위치 기준으로 이어 읽으므로 페이지 사이에 새 기록이 끼어들어도 이미 읽은 항목을 다시 주지 않는다.
 */
const {
  requireId,
  requireTimestamp,
  requireLimit,
  encodeCursor,
  decodeCursor,
} = require('../../shared/userCourse');

const keyOf = (userId, courseId) => JSON.stringify([userId, courseId]);

const compare = (a, b) =>
  a.at < b.at ? 1 : a.at > b.at ? -1 : a.courseId.localeCompare(b.courseId);

const page = (rows, { limit, cursor }, toItem) => {
  const size = requireLimit(limit);
  const after = decodeCursor(cursor);
  const sorted = [...rows].sort(compare);
  const rest = after ? sorted.filter((row) => compare(row, after) > 0) : sorted;
  if (size === undefined || rest.length <= size) return { items: rest.map(toItem) };
  const items = rest.slice(0, size);
  return { items: items.map(toItem), nextCursor: encodeCursor(items[items.length - 1]) };
};

class InMemoryUserCourseStore {
  constructor() {
    this.saved = new Map();
    this.recent = new Map();
  }

  async save({ userId, courseId, savedAt }) {
    requireId('userId', userId);
    requireId('courseId', courseId);
    savedAt = requireTimestamp('savedAt', savedAt);
    const key = keyOf(userId, courseId);
    if (this.saved.has(key)) return { created: false };
    this.saved.set(key, { userId, courseId, savedAt });
    return { created: true };
  }

  async remove({ userId, courseId }) {
    requireId('userId', userId);
    requireId('courseId', courseId);
    return { removed: this.saved.delete(keyOf(userId, courseId)) };
  }

  async recordRecent({ userId, courseId, viewedAt, returnRecord = true }) {
    requireId('userId', userId);
    requireId('courseId', courseId);
    viewedAt = requireTimestamp('viewedAt', viewedAt);
    const key = keyOf(userId, courseId);
    const existing = this.recent.get(key);
    if (!existing) {
      this.recent.set(key, { userId, courseId, viewedAt, updatedAt: viewedAt });
      if (returnRecord === false) return { created: true, updated: true };
      return { created: true, viewed_at: viewedAt, updated_at: viewedAt };
    }
    // 뒤늦게 도착한 과거 시각은 무시한다(순서 역전 방지).
    const updated = viewedAt > existing.updatedAt;
    if (updated) existing.updatedAt = viewedAt;
    // returnRecord:false는 DynamoDB 구현처럼 저장된 시각을 돌려주지 않는다(#55).
    if (returnRecord === false) return { created: false, updated };
    return { created: false, viewed_at: existing.viewedAt, updated_at: existing.updatedAt };
  }

  async removeRecent({ userId, courseId }) {
    requireId('userId', userId);
    requireId('courseId', courseId);
    return { removed: this.recent.delete(keyOf(userId, courseId)) };
  }

  /** #59: 이 사용자의 저장·최근 기록을 모두 지운다. 걷기 기록(WALK#, STATS)은 InMemoryWalkLog가 따로 둔다. */
  async removeAllForUser({ userId }) {
    requireId('userId', userId);
    let removed = 0;
    for (const rows of [this.saved, this.recent]) {
      for (const [key, row] of rows) {
        if (row.userId === userId && rows.delete(key)) removed += 1;
      }
    }
    return { removed };
  }

  async getCounts({ userId }) {
    const count = (rows) => [...rows.values()].filter((row) => row.userId === userId).length;
    return { saved_courses_count: count(this.saved), recent_courses_count: count(this.recent) };
  }

  async listSaved({ userId, limit, cursor }) {
    requireId('userId', userId);
    const rows = [...this.saved.values()]
      .filter((row) => row.userId === userId)
      .map((row) => ({ ...row, at: row.savedAt }));
    return page(rows, { limit, cursor }, ({ courseId, savedAt }) => ({
      course_id: courseId,
      saved_at: savedAt,
    }));
  }

  async listRecent({ userId, limit, cursor }) {
    requireId('userId', userId);
    const rows = [...this.recent.values()]
      .filter((row) => row.userId === userId)
      .map((row) => ({ ...row, at: row.updatedAt }));
    return page(rows, { limit, cursor }, ({ courseId, viewedAt, updatedAt }) => ({
      course_id: courseId,
      viewed_at: viewedAt,
      updated_at: updatedAt,
    }));
  }
}

module.exports = { InMemoryUserCourseStore };
