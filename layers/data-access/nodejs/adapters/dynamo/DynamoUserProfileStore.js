/** PORT_CONTRACTS.md 1절 · #115. 프로필 설정 기본값은 기존 getProfile과 일치시킨다. */
const { GetCommand } = require('@aws-sdk/lib-dynamodb');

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
    if (!Item) return null;
    return {
      userId: Item.user_id,
      email: Item.email,
      nickname: Item.nickname,
      language: Item.language || 'ko',
      distanceUnit: Item.distance_unit || 'km',
      isDarkModeEnabled: Item.is_dark_mode_enabled || false,
      allowLocationStorage: Item.allow_location_storage || false,
      isActive: Item.is_active,
      createdAt: Item.created_at,
      ...(Item.deleted_at && { deactivatedAt: Item.deleted_at }),
    };
  }
}

module.exports = { DynamoUserProfileStore };
