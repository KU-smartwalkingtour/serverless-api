/**
 * PORT_CONTRACTS.md 1절 · #44 · #115. COURSE_DATA(키: course_id)를 읽기만 한다.
 * 코스 행은 원본 그대로 반환하고 구조 키(PK, SK, sort_key)만 뺀다. 정렬과 제한은 유스케이스에 맡긴다.
 */
const { BatchGetCommand, GetCommand, ScanCommand } = require('@aws-sdk/lib-dynamodb');
const { StoreError } = require('../../shared/errors');
const { isCourseId, isCourseRow, courseRow, uniqueCourseIds } = require('../../shared/courseRow');

/** DynamoDB BatchGetItem 한 번에 보낼 수 있는 최대 키 수. */
const BATCH_GET_LIMIT = 100;
const DEFAULT_MAX_RETRIES = 3;
const defaultRetryDelay = (attempt) => 50 * 2 ** (attempt - 1);
const sleep = (ms) => (ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : undefined);

class DynamoCourseStore {
  /**
   * @param {{ client: object, tableName: string, maxRetries?: number,
   *   retryDelay?: (attempt:number) => number }} options
   *   maxRetries 미처리 키(UnprocessedKeys)를 다시 요청하는 최대 횟수
   *   retryDelay 재요청 전 대기 시간(ms). attempt는 1부터 센다
   */
  constructor({
    client,
    tableName,
    maxRetries = DEFAULT_MAX_RETRIES,
    retryDelay = defaultRetryDelay,
  }) {
    if (!tableName) throw new Error('DynamoCourseStore requires tableName');
    this.client = client;
    this.tableName = tableName;
    this.maxRetries = maxRetries;
    this.retryDelay = retryDelay;
  }

  async findById(id) {
    if (!isCourseId(id)) return null;
    const { Item } = await this.client.send(
      new GetCommand({ TableName: this.tableName, Key: { course_id: id } }),
    );
    return Item && isCourseRow(Item) ? courseRow(Item) : null;
  }

  /**
   * 중복을 없앤 뒤 100개씩 나눠 읽는다. 미처리 키는 한도 안에서 다시 요청하고,
   * 끝내 남으면 거부한다. 조회를 마친 뒤에도 없는 ID만 결과에서 생략한다(요청 순서 유지).
   */
  async findByIds(ids) {
    const unique = uniqueCourseIds(ids);
    const found = new Map();
    for (let start = 0; start < unique.length; start += BATCH_GET_LIMIT) {
      const rows = await this.batchGet(unique.slice(start, start + BATCH_GET_LIMIT));
      for (const row of rows) {
        if (isCourseRow(row)) found.set(row.course_id, courseRow(row));
      }
    }
    return unique.filter((id) => found.has(id)).map((id) => found.get(id));
  }

  async batchGet(ids) {
    const rows = [];
    let keys = ids.map((id) => ({ course_id: id }));
    for (let attempt = 0; keys.length > 0; attempt += 1) {
      if (attempt > this.maxRetries) {
        throw new StoreError(
          `CourseStore.findByIds: 재시도 ${this.maxRetries}회 후에도 미처리 키 ${keys.length}개가 남았다`,
        );
      }
      if (attempt > 0) await sleep(this.retryDelay(attempt));
      const { Responses, UnprocessedKeys } = await this.client.send(
        new BatchGetCommand({ RequestItems: { [this.tableName]: { Keys: keys } } }),
      );
      rows.push(...(Responses?.[this.tableName] ?? []));
      keys = UnprocessedKeys?.[this.tableName]?.Keys ?? [];
    }
    return rows;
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
        if (isCourseRow(row) && (!difficulty || row.course_difficulty === difficulty)) {
          courses.push(courseRow(row));
        }
      }
      // 필터 결과가 빈 페이지여도 다음 키가 있으면 계속 읽는다.
      cursor = page.LastEvaluatedKey;
    } while (cursor);
    return courses;
  }
}

module.exports = { DynamoCourseStore, BATCH_GET_LIMIT };
