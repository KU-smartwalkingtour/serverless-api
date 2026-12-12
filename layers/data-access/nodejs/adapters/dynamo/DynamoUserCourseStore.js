/** PORT_CONTRACTS.md 1절 · #115. 프로필에 필요한 개수만 읽고 코스 목록은 전송하지 않는다. */
const { QueryCommand } = require('@aws-sdk/lib-dynamodb');

class DynamoUserCourseStore {
  constructor({ client, tableName }) {
    if (!tableName) throw new Error('DynamoUserCourseStore requires tableName');
    this.client = client;
    this.tableName = tableName;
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

  async getCounts({ userId }) {
    const [saved_courses_count, recent_courses_count] = await Promise.all([
      this.#count(userId, 'SAVED#'),
      this.#count(userId, 'RECENT#'),
    ]);
    return { saved_courses_count, recent_courses_count };
  }
}

module.exports = { DynamoUserCourseStore };
