const { GetCommand, PutCommand } = require('@aws-sdk/lib-dynamodb');
const { parseExpiresAt, assertKey } = require('../../ports/SafetyCache');

/**
 * SafetyCache의 DynamoDB 구현.
 *
 * 테이블(SAFETY_CACHE): 파티션 키 cache_key(S). 항목 { cache_key, value, expires_at, ttl }
 * - expires_at: 만료 시각(UTC ISO 8601). get은 이것으로 만료를 판단한다.
 * - ttl: DynamoDB TTL 속성. Number 타입 epoch 초. DynamoDB는 만료 뒤 며칠까지 항목을 남길 수 있으므로
 *   읽을 때 expires_at으로 다시 거른다.
 *
 * 설계상 data-access Layer에 둘 어댑터다. #43에서 Layer로 옮긴다.
 */
class DynamoSafetyCache {
  /**
   * @param {{ client: import('@aws-sdk/lib-dynamodb').DynamoDBDocumentClient,
   *           tableName: string, now?: () => number }} options
   */
  constructor({ client, tableName, now = Date.now }) {
    if (!tableName) throw new Error('DynamoSafetyCache requires tableName');
    this.client = client;
    this.tableName = tableName;
    this.now = now;
  }

  async get(key) {
    assertKey(key);
    const { Item } = await this.client.send(
      new GetCommand({ TableName: this.tableName, Key: { cache_key: key } }),
    );
    if (!Item) return null;
    const expiresAtMs = Date.parse(Item.expires_at);
    if (!Number.isFinite(expiresAtMs) || this.now() >= expiresAtMs) return null;
    return Item.value;
  }

  async put({ key, value, expiresAt }) {
    assertKey(key);
    const expiresAtMs = parseExpiresAt(expiresAt);
    await this.client.send(
      new PutCommand({
        TableName: this.tableName,
        Item: {
          cache_key: key,
          value,
          expires_at: expiresAt,
          ttl: Math.floor(expiresAtMs / 1000),
        },
      }),
    );
  }
}

module.exports = { DynamoSafetyCache };
