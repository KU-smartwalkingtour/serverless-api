/** PORT_CONTRACTS.md 1절 · #115. 홈 화면용 요약만 읽고 정렬과 제한은 유스케이스에 맡긴다. */
const { ScanCommand } = require('@aws-sdk/lib-dynamodb');
const { isCourseRow, toSummary } = require('../../shared/courseSummary');

class DynamoCourseStore {
  constructor({ client, tableName }) {
    if (!tableName) throw new Error('DynamoCourseStore requires tableName');
    this.client = client;
    this.tableName = tableName;
  }

  async search({ difficulty } = {}) {
    const courses = [];
    let cursor;
    do {
      const page = await this.client.send(
        new ScanCommand({
          TableName: this.tableName,
          FilterExpression: 'attribute_exists(course_id) AND attribute_not_exists(PK)',
          ...(cursor && { ExclusiveStartKey: cursor }),
        }),
      );
      for (const row of page.Items ?? []) {
        if (isCourseRow(row) && (difficulty === undefined || row.course_difficulty === difficulty))
          courses.push(toSummary(row));
      }
      // 필터 결과가 빈 페이지여도 다음 키가 있으면 계속 읽는다.
      cursor = page.LastEvaluatedKey;
    } while (cursor);
    return courses;
  }
}

module.exports = { DynamoCourseStore };
