/** PORT_CONTRACTS.md 1절 · #49. AS-IS changePassword가 읽고 쓰던 AUTH_DATA의 PASSWORD_ITEM 행. */
const { GetCommand, UpdateCommand } = require('@aws-sdk/lib-dynamodb');

const PASSWORD_SORT_KEY = 'PASSWORD_ITEM';

class DynamoPasswordCredentialStore {
  constructor({ client, tableName }) {
    if (!tableName) throw new Error('DynamoPasswordCredentialStore requires tableName');
    this.client = client;
    this.tableName = tableName;
  }

  keyOf(userId) {
    return { user_id: userId, sort_key: PASSWORD_SORT_KEY };
  }

  async getHash(userId) {
    const { Item } = await this.client.send(
      new GetCommand({ TableName: this.tableName, Key: this.keyOf(userId) }),
    );
    return Item?.password_hash || null;
  }

  async updateHash({ userId, passwordHash, at }) {
    await this.client.send(
      new UpdateCommand({
        TableName: this.tableName,
        Key: this.keyOf(userId),
        UpdateExpression: 'set password_hash = :hash, updated_at = :now',
        ExpressionAttributeValues: { ':hash': passwordHash, ':now': at },
      }),
    );
  }
}

module.exports = { DynamoPasswordCredentialStore };
