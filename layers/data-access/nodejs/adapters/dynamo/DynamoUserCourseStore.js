/**
 * PORT_CONTRACTS.md 1절 · #115, #46 (F4)
 *
 * 테이블: USER_COURSE (PK user_id, SK sort_key = SAVED#<courseId> | RECENT#<courseId>)
 * GSI:   usercourse_saved_at_index   (user_id, saved_at)   SAVED 행에만 saved_at이 있어 희소 인덱스다.
 *        usercourse_updated_at_index (user_id, updated_at) RECENT 행에만 updated_at이 있어 희소 인덱스다.
 *
 * 생성·삭제 여부는 미리 읽지 않고 조건부 쓰기의 결과로만 판단한다. 동시 요청에서도 한 요청만 created/removed다.
 * 목록은 GSI 최종 일관성을 따른다. 방금 쓴 기록은 인덱스 반영 뒤에 순서에 나타난다.
 *
 * #59: removeAllForUser는 사용자 파티션 전체(SAVED#, RECENT#, WALK#, STATS)를 강한 일관성 Query로 읽어
 * BatchWriteItem 25개 단위로 지운다. 미처리 항목은 백오프 뒤 다시 보내고, 끝내 남으면 StoreError를 던진다.
 */
const {
  BatchWriteCommand,
  DeleteCommand,
  GetCommand,
  PutCommand,
  QueryCommand,
  UpdateCommand,
} = require('@aws-sdk/lib-dynamodb');
const { StoreError } = require('../../shared/errors');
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

/** 조건 실패 뒤 단건 조회 사이에 행이 지워지는 경합을 몇 번까지 다시 시도할지. */
const RECORD_RECENT_ATTEMPTS = 3;

/** BatchWriteItem 한 번에 보낼 수 있는 최대 요청 수(DynamoDB 한도). */
const BATCH_SIZE = 25;
/** 미처리 항목(UnprocessedItems)을 다시 보내는 최대 횟수(첫 시도 포함). */
const BATCH_ATTEMPTS = 5;
const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const isConditionFailed = (err) => err?.name === 'ConditionalCheckFailedException';

class DynamoUserCourseStore {
  /**
   * @param {{client:object, tableName:string, batchAttempts?:number, sleep?:(ms:number)=>Promise<void>}} options
   *   batchAttempts·sleep은 테스트에서 재시도를 빠르게 확인하려고 둔다.
   */
  constructor({ client, tableName, batchAttempts = BATCH_ATTEMPTS, sleep = defaultSleep }) {
    if (!tableName) throw new Error('DynamoUserCourseStore requires tableName');
    this.client = client;
    this.tableName = tableName;
    this.batchAttempts = batchAttempts;
    this.sleep = sleep;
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
   * 한 번의 조건부 Update로 생성과 갱신을 처리하고, 기록된 행의 시각을 함께 돌려준다(#49).
   * - 행이 없으면 viewed_at, updated_at을 모두 viewedAt으로 만든다. created:true
   * - 행이 있으면 viewed_at은 유지하고, viewedAt이 기존 updated_at보다 늦을 때만 updated_at을 바꾼다.
   *   ALL_OLD 응답의 이전 행으로 결과 시각을 정한다. created:false
   * - 같거나 이른 시각은 조건 실패로 아무것도 바꾸지 않는다(순서 역전 방지).
   *   이때는 강한 일관성 단건 조회로 저장된 시각을 읽어 돌려준다.
   *   그 사이 행이 지워졌으면 같은 조건부 Update를 다시 시도한다.
   *
   * returnRecord:false(#55 · D13, 코스 상세·좌표 조회의 기록)는 저장된 시각을 돌려주지 않는다.
   * 조건부 Update 한 번으로 끝나며 조건 실패여도 단건 조회(GetItem)를 하지 않는다.
   * 결과는 { created, updated }다. 그래서 이 경로만 쓰는 함수는 USER_COURSE UpdateItem 권한만 있으면 된다.
   */
  async recordRecent({ userId, courseId, viewedAt, returnRecord = true }) {
    requireId('userId', userId);
    requireId('courseId', courseId);
    viewedAt = requireTimestamp('viewedAt', viewedAt);
    const Key = { user_id: userId, sort_key: RECENT + courseId };
    if (returnRecord === false) {
      const { created, updated } = await this.#updateRecent(Key, courseId, viewedAt);
      return { created, updated };
    }
    for (let attempt = 0; attempt < RECORD_RECENT_ATTEMPTS; attempt += 1) {
      const { updated, old } = await this.#updateRecent(Key, courseId, viewedAt);
      if (updated) {
        if (!old) return { created: true, viewed_at: viewedAt, updated_at: viewedAt };
        return { created: false, viewed_at: old.viewed_at ?? viewedAt, updated_at: viewedAt };
      }
      const { Item } = await this.client.send(
        new GetCommand({ TableName: this.tableName, Key, ConsistentRead: true }),
      );
      if (Item) {
        return {
          created: false,
          viewed_at: Item.viewed_at ?? Item.updated_at,
          updated_at: Item.updated_at,
        };
      }
    }
    throw new StoreError(`recent ${userId}/${courseId}: 기록 결과를 확정하지 못했다`);
  }

  /**
   * recordRecent의 조건부 Update 한 번. 조건 실패는 updated:false로 돌려주고 다른 오류는 그대로 던진다.
   * old는 ALL_OLD 응답의 이전 행이다(없으면 새로 만든 행).
   */
  async #updateRecent(Key, courseId, viewedAt) {
    try {
      const { Attributes: old } = await this.client.send(
        new UpdateCommand({
          TableName: this.tableName,
          Key,
          UpdateExpression:
            'SET course_id = :cid, viewed_at = if_not_exists(viewed_at, :at), updated_at = :at',
          ConditionExpression:
            'attribute_not_exists(sort_key) OR attribute_not_exists(updated_at) OR updated_at < :at',
          ExpressionAttributeValues: { ':cid': courseId, ':at': viewedAt },
          ReturnValues: 'ALL_OLD',
        }),
      );
      return { created: !old, updated: true, old };
    } catch (err) {
      if (!isConditionFailed(err)) throw err;
      return { created: false, updated: false };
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

  async removeAllForUser({ userId }) {
    requireId('userId', userId);
    let removed = 0;
    let startKey;
    do {
      const page = await this.client.send(
        new QueryCommand({
          TableName: this.tableName,
          KeyConditionExpression: 'user_id = :uid',
          ExpressionAttributeValues: { ':uid': userId },
          ProjectionExpression: 'user_id, sort_key',
          ConsistentRead: true,
          ...(startKey && { ExclusiveStartKey: startKey }),
        }),
      );
      const keys = (page.Items ?? []).map(({ user_id, sort_key }) => ({ user_id, sort_key }));
      for (let i = 0; i < keys.length; i += BATCH_SIZE) {
        await this.#batchDelete(userId, keys.slice(i, i + BATCH_SIZE));
      }
      removed += keys.length;
      startKey = page.LastEvaluatedKey;
    } while (startKey);
    return { removed };
  }

  /** 키 25개 이하를 지운다. 미처리 항목은 지수 백오프 뒤 그것만 다시 보낸다. */
  async #batchDelete(userId, keys) {
    let requests = keys.map((Key) => ({ DeleteRequest: { Key } }));
    for (let attempt = 0; attempt < this.batchAttempts; attempt += 1) {
      if (attempt > 0) await this.sleep(50 * 2 ** (attempt - 1));
      const { UnprocessedItems } = await this.client.send(
        new BatchWriteCommand({ RequestItems: { [this.tableName]: requests } }),
      );
      requests = UnprocessedItems?.[this.tableName] ?? [];
      if (requests.length === 0) return;
    }
    throw new StoreError(
      `user ${userId}: 기록 ${requests.length}건을 지우지 못했다(BatchWriteItem 미처리)`,
    );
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
