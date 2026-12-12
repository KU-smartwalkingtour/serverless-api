/**
 * PORT_CONTRACTS.md 1절 · #115, #46 (F4)
 *
 * 테이블: USER_COURSE (PK user_id, SK sort_key = SAVED#<courseId> | RECENT#<courseId>)
 * GSI:   usercourse_saved_at_index   (user_id, saved_at)   SAVED 행에만 saved_at이 있어 희소 인덱스다.
 *        usercourse_updated_at_index (user_id, updated_at) RECENT 행에만 updated_at이 있어 희소 인덱스다.
 *
 * 생성·삭제 여부는 미리 읽지 않고 조건부 쓰기의 결과로만 판단한다. 동시 요청에서도 한 요청만 created/removed다.
 * 목록은 GSI 최종 일관성을 따른다. 방금 쓴 기록은 인덱스 반영 뒤에 순서에 나타난다.
 */
const { DeleteCommand, PutCommand, QueryCommand, UpdateCommand } = require('@aws-sdk/lib-dynamodb');
const {
  SAVED,
  RECENT,
  requireId,
  requireTimestamp,
  requireLimit,
  encodeCursor,
  decodeCursor,
} = require('../../shared/userCourse');

const INDEX = Object.freeze({
  saved: { name: 'usercourse_saved_at_index', prefix: SAVED, attr: 'saved_at' },
  recent: { name: 'usercourse_updated_at_index', prefix: RECENT, attr: 'updated_at' },
});

const isConditionFailed = (err) => err?.name === 'ConditionalCheckFailedException';

class DynamoUserCourseStore {
  constructor({ client, tableName }) {
    if (!tableName) throw new Error('DynamoUserCourseStore requires tableName');
    this.client = client;
    this.tableName = tableName;
  }

  async save({ userId, courseId, savedAt }) {
    requireId('userId', userId);
    requireId('courseId', courseId);
    savedAt = requireTimestamp('savedAt', savedAt);
    try {
      await this.client.send(
        new PutCommand({
          TableName: this.tableName,
          Item: {
            user_id: userId,
            sort_key: SAVED + courseId,
            course_id: courseId,
            saved_at: savedAt,
          },
          ConditionExpression: 'attribute_not_exists(sort_key)',
        }),
      );
      return { created: true };
    } catch (err) {
      if (isConditionFailed(err)) return { created: false };
      throw err;
    }
  }

  async remove({ userId, courseId }) {
    return this.#delete(userId, courseId, SAVED);
  }

  /**
   * 한 번의 조건부 Update로 생성과 갱신을 처리한다.
   * - 행이 없으면 viewed_at, updated_at을 모두 viewedAt으로 만든다.
   * - 행이 있으면 viewed_at은 유지하고, viewedAt이 기존 updated_at보다 늦을 때만 updated_at을 바꾼다.
   * - 같거나 이른 시각은 조건 실패로 아무것도 바꾸지 않는다(순서 역전 방지).
   */
  async recordRecent({ userId, courseId, viewedAt }) {
    requireId('userId', userId);
    requireId('courseId', courseId);
    viewedAt = requireTimestamp('viewedAt', viewedAt);
    try {
      const { Attributes } = await this.client.send(
        new UpdateCommand({
          TableName: this.tableName,
          Key: { user_id: userId, sort_key: RECENT + courseId },
          UpdateExpression:
            'SET course_id = :cid, viewed_at = if_not_exists(viewed_at, :at), updated_at = :at',
          ConditionExpression:
            'attribute_not_exists(sort_key) OR attribute_not_exists(updated_at) OR updated_at < :at',
          ExpressionAttributeValues: { ':cid': courseId, ':at': viewedAt },
          ReturnValues: 'ALL_OLD',
        }),
      );
      return { created: !Attributes };
    } catch (err) {
      if (isConditionFailed(err)) return { created: false };
      throw err;
    }
  }

  async removeRecent({ userId, courseId }) {
    return this.#delete(userId, courseId, RECENT);
  }

  async listSaved({ userId, limit, cursor }) {
    return this.#list(INDEX.saved, { userId, limit, cursor }, (row, courseId) => ({
      course_id: courseId,
      saved_at: row.saved_at,
    }));
  }

  async listRecent({ userId, limit, cursor }) {
    return this.#list(INDEX.recent, { userId, limit, cursor }, (row, courseId) => ({
      course_id: courseId,
      viewed_at: row.viewed_at ?? row.updated_at,
      updated_at: row.updated_at,
    }));
  }

  async getCounts({ userId }) {
    const [saved_courses_count, recent_courses_count] = await Promise.all([
      this.#count(userId, SAVED),
      this.#count(userId, RECENT),
    ]);
    return { saved_courses_count, recent_courses_count };
  }

  async #delete(userId, courseId, prefix) {
    requireId('userId', userId);
    requireId('courseId', courseId);
    try {
      await this.client.send(
        new DeleteCommand({
          TableName: this.tableName,
          Key: { user_id: userId, sort_key: prefix + courseId },
          ConditionExpression: 'attribute_exists(sort_key)',
        }),
      );
      return { removed: true };
    } catch (err) {
      if (isConditionFailed(err)) return { removed: false };
      throw err;
    }
  }

  /**
   * GSI를 최신순으로 읽는다. limit이 있으면 한 건을 더 읽어 다음 페이지가 실제로 있을 때만 커서를 준다.
   * 커서는 마지막 항목의 (시각, 코스 ID)이며 ExclusiveStartKey로 복원한다. 다른 사용자의 키는 만들 수 없다.
   */
  async #list(index, { userId, limit, cursor }, toItem) {
    requireId('userId', userId);
    const size = requireLimit(limit);
    const after = decodeCursor(cursor);
    const rows = [];
    let startKey = after && {
      user_id: userId,
      sort_key: index.prefix + after.courseId,
      [index.attr]: after.at,
    };
    do {
      const page = await this.client.send(
        new QueryCommand({
          TableName: this.tableName,
          IndexName: index.name,
          KeyConditionExpression: 'user_id = :uid',
          FilterExpression: 'begins_with(sort_key, :prefix)',
          ExpressionAttributeValues: { ':uid': userId, ':prefix': index.prefix },
          ScanIndexForward: false,
          ...(size !== undefined && { Limit: size + 1 - rows.length }),
          ...(startKey && { ExclusiveStartKey: startKey }),
        }),
      );
      rows.push(...(page.Items ?? []));
      startKey = page.LastEvaluatedKey;
    } while (startKey && (size === undefined || rows.length <= size));

    const courseIdOf = (row) => row.sort_key.slice(index.prefix.length);
    const kept = size !== undefined && rows.length > size ? rows.slice(0, size) : rows;
    const items = kept.map((row) => toItem(row, courseIdOf(row)));
    if (kept.length === rows.length) return { items };
    const last = kept[kept.length - 1];
    return {
      items,
      nextCursor: encodeCursor({ at: last[index.attr], courseId: courseIdOf(last) }),
    };
  }

  async #count(userId, prefix) {
    let count = 0;
    let cursor;
    do {
      const page = await this.client.send(
        new QueryCommand({
          TableName: this.tableName,
          KeyConditionExpression: 'user_id = :uid AND begins_with(sort_key, :sk)',
          ExpressionAttributeValues: { ':uid': userId, ':sk': prefix },
          Select: 'COUNT',
          ...(cursor && { ExclusiveStartKey: cursor }),
        }),
      );
      count += page.Count ?? 0;
      cursor = page.LastEvaluatedKey;
    } while (cursor);
    return count;
  }
}

module.exports = { DynamoUserCourseStore };
