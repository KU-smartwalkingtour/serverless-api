/** PORT_CONTRACTS.md 1절 · #44 · #115. 응답을 편집해도 메모리에 저장한 원본이 바뀌지 않게 복사한다. */
const { isCourseRow, courseRow, uniqueCourseIds } = require('../../shared/courseRow');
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

  /** 중복 ID는 한 번만, 요청 순서대로 반환한다. 없는 ID와 식별할 수 없는 ID는 생략한다. */
  async findByIds(ids) {
    return uniqueCourseIds(ids)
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
