/**
 * PORT_CONTRACTS.md 1절 · #49. AUTH_DATA의 TOKEN# 행 중 폐기되지 않은 것에 revoked_at을 쓴다.
 * AS-IS withdraw와 같은 Query·UpdateItem을 쓰고, 다음 페이지까지 모두 읽는다.
 */
const { QueryCommand, UpdateCommand } = require('@aws-sdk/lib-dynamodb');

class DynamoAuthTokenStore {
  constructor({ client, tableName }) {
    if (!tableName) throw new Error('DynamoAuthTokenStore requires tableName');
    this.client = client;
    this.tableName = tableName;
  }

  async #activeTokens(userId) {
    const tokens = [];
    let cursor;
    do {
      const page = await this.client.send(
        new QueryCommand({
          TableName: this.tableName,
          KeyConditionExpression: 'user_id = :uid AND begins_with(sort_key, :prefix)',
          FilterExpression: 'attribute_not_exists(revoked_at)',
          ExpressionAttributeValues: { ':uid': userId, ':prefix': 'TOKEN#' },
          ...(cursor && { ExclusiveStartKey: cursor }),
        }),
      );
      tokens.push(...(page.Items ?? []));
      cursor = page.LastEvaluatedKey;
    } while (cursor);
    return tokens;
  }

  async revokeAll({ userId, at }) {
    const tokens = await this.#activeTokens(userId);
    await Promise.all(
      tokens.map((token) =>
        this.client.send(
          new UpdateCommand({
            TableName: this.tableName,
            Key: { user_id: userId, sort_key: token.sort_key },
            UpdateExpression: 'set revoked_at = :now',
            ExpressionAttributeValues: { ':now': at },
          }),
        ),
      ),
    );
    return { revoked: tokens.length };
  }
}

module.exports = { DynamoAuthTokenStore };
