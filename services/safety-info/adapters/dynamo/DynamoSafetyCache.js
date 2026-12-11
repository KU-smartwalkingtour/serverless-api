const { GetCommand, PutCommand } = require('@aws-sdk/lib-dynamodb');
const {
  parseExpiresAt,
  assertKey,
  readEntry,
  STALE_RETENTION_MS,
} = require('../../ports/SafetyCache');

/**
 * SafetyCache의 DynamoDB 구현.
 *
 * 테이블(SAFETY_CACHE): 파티션 키 cache_key(S). 항목 { cache_key, value, expires_at, ttl }
 * - expires_at: 만료 시각(UTC ISO 8601). get은 이것으로 만료를 판단한다.
 * - ttl: DynamoDB TTL 속성. Number 타입 epoch 초. 만료 뒤에도 stale로 쓸 수 있게
 *   expires_at + 1일(STALE_RETENTION_MS)로 둔다(P4 2.1). DynamoDB는 ttl이 지난 뒤에도 며칠까지
 *   항목을 남길 수 있으므로 읽을 때 ttl로 다시 거른다.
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

  async get(key, options = {}) {
    assertKey(key);
    const { Item } = await this.client.send(
      new GetCommand({ TableName: this.tableName, Key: { cache_key: key } }),
    );
    if (!Item) return null;
    return readEntry(
      {
        value: Item.value,
        expiresAtMs: Date.parse(Item.expires_at),
        deleteAtMs: Number(Item.ttl) * 1000,
      },
      this.now(),
      options,
    );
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
          ttl: Math.floor((expiresAtMs + STALE_RETENTION_MS) / 1000),
        },
      }),
    );
  }
}

module.exports = { DynamoSafetyCache };
