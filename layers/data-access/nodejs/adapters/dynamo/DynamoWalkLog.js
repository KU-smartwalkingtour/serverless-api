/** PORT_CONTRACTS.md 1절 · #115. 활동 항목이 없어도 기존 통계와 같은 초기값을 반환한다. */
const { GetCommand } = require('@aws-sdk/lib-dynamodb');

class DynamoWalkLog {
  constructor({ client, tableName }) {
    if (!tableName) throw new Error('DynamoWalkLog requires tableName');
    this.client = client;
    this.tableName = tableName;
  }

  async getStats(userId) {
    const { Item } = await this.client.send(
      new GetCommand({
        TableName: this.tableName,
        Key: { user_id: userId, sort_key: 'USER_ACTIVITY_ITEM' },
      }),
    );
    return {
      user_id: Item ? Item.user_id : userId,
      total_walk_distance_km: Item?.total_walk_distance_km || 0,
      updated_at: Item?.updated_at || null,
    };
  }
}

module.exports = { DynamoWalkLog };
