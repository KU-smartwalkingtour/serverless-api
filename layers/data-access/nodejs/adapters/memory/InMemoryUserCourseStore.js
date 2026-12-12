/** PORT_CONTRACTS.md 1절 · #115 */
/**
 * UserCourseStore의 가장 단순한 메모리 구현.
 * 목록 커서는 "마지막으로 돌려준 위치"를 base64url로 감싼 불투명 문자열이다.
 */

const keyOf = (userId, courseId) => JSON.stringify([userId, courseId]);

const encodeCursor = (offset) => Buffer.from(JSON.stringify({ offset })).toString('base64url');
const decodeCursor = (cursor) =>
  cursor ? JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')).offset : 0;

const page = (rows, { limit, cursor }) => {
  const start = decodeCursor(cursor);
  const end = limit === undefined ? rows.length : start + limit;
  const items = rows.slice(start, end);
  return end < rows.length ? { items, nextCursor: encodeCursor(end) } : { items };
};

const newestFirst = (field) => (a, b) =>
  Date.parse(b[field]) - Date.parse(a[field]) || a.courseId.localeCompare(b.courseId);

class InMemoryUserCourseStore {
  constructor() {
    this.saved = new Map();
    this.recent = new Map();
  }

  async save({ userId, courseId, savedAt }) {
    const key = keyOf(userId, courseId);
    if (!this.saved.has(key)) {
      this.saved.set(key, { userId, courseId, savedAt });
    }
  }

  async remove({ userId, courseId }) {
    this.saved.delete(keyOf(userId, courseId));
  }

  async recordRecent({ userId, courseId, viewedAt }) {
    const key = keyOf(userId, courseId);
    const existing = this.recent.get(key);
    if (!existing) {
      this.recent.set(key, { userId, courseId, viewedAt, updatedAt: viewedAt });
      return;
    }
    if (Date.parse(viewedAt) > Date.parse(existing.updatedAt)) {
      existing.updatedAt = viewedAt;
    }
  }

  async getCounts({ userId }) {
    const count = (rows) => [...rows.values()].filter((row) => row.userId === userId).length;
    return { saved_courses_count: count(this.saved), recent_courses_count: count(this.recent) };
  }

  async listSaved({ userId, limit, cursor }) {
    const rows = [...this.saved.values()]
      .filter((row) => row.userId === userId)
      .sort(newestFirst('savedAt'))
      .map(({ courseId, savedAt }) => ({ course_id: courseId, saved_at: savedAt }));
    return page(rows, { limit, cursor });
  }

  async listRecent({ userId, limit, cursor }) {
    const rows = [...this.recent.values()]
      .filter((row) => row.userId === userId)
      .sort(newestFirst('updatedAt'))
      .map(({ courseId, viewedAt, updatedAt }) => ({
        course_id: courseId,
        viewed_at: viewedAt,
        updated_at: updatedAt,
      }));
    return page(rows, { limit, cursor });
  }
}

module.exports = { InMemoryUserCourseStore };
