/** PORT_CONTRACTS.md 1절 · #115. 프로필 설정 기본값은 기존 getProfile과 일치시킨다. */
const { GetCommand } = require('@aws-sdk/lib-dynamodb');

const { profileOf } = require('../../shared/profile');

class DynamoUserProfileStore {
  constructor({ client, tableName }) {
    if (!tableName) throw new Error('DynamoUserProfileStore requires tableName');
    this.client = client;
    this.tableName = tableName;
  }

  async get(userId) {
    const { Item } = await this.client.send(
      new GetCommand({
        TableName: this.tableName,
        Key: { user_id: userId, sort_key: 'USER_INFO_ITEM' },
      }),
    );
    return Item ? profileOf(Item) : null;
  }
}

module.exports = { DynamoUserProfileStore };
