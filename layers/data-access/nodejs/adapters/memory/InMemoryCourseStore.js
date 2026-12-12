/** PORT_CONTRACTS.md 1절 · #115. 응답을 편집해도 메모리에 저장한 원본이 바뀌지 않게 복사한다. */
const { isCourseRow, courseRow } = require('../../shared/courseRow');
const copyCourse = (row) => structuredClone(courseRow(row));

class InMemoryCourseStore {
  /** @param {{ rows?: object[] }} options rows: COURSE_DATA 항목 모양의 배열 */
  constructor({ rows = [] } = {}) {
    this.rows = new Map(rows.map((row) => [row.course_id, structuredClone(row)]));
  }

  async findById(id) {
    const row = this.rows.get(id);
    return row && isCourseRow(row) ? copyCourse(row) : null;
  }

  async findByIds(ids) {
    return ids
      .map((id) => this.rows.get(id))
      .filter((row) => row && isCourseRow(row))
      .map(copyCourse);
  }

  async search({ difficulty } = {}) {
    return [...this.rows.values()]
      .filter(isCourseRow)
      .filter((row) => !difficulty || row.course_difficulty === difficulty)
      .map(copyCourse);
  }
}

module.exports = { InMemoryCourseStore };
