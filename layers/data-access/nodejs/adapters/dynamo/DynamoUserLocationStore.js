/** PORT_CONTRACTS.md 1절 · #49. AS-IS updateCoordinates와 같은 UpdateItem으로 활동 행에 위치를 쓴다. */
const { UpdateCommand } = require('@aws-sdk/lib-dynamodb');

const { ACTIVITY_SORT_KEY } = require('../../shared/walk');

class DynamoUserLocationStore {
  constructor({ client, tableName }) {
    if (!tableName) throw new Error('DynamoUserLocationStore requires tableName');
    this.client = client;
    this.tableName = tableName;
  }

  async updateCoordinates({ userId, latitude, longitude, at }) {
    await this.client.send(
      new UpdateCommand({
        TableName: this.tableName,
        Key: { user_id: userId, sort_key: ACTIVITY_SORT_KEY },
        UpdateExpression: 'set latitude = :lat, longitude = :lon, updated_at = :now',
        ExpressionAttributeValues: { ':lat': latitude, ':lon': longitude, ':now': at },
      }),
    );
  }
}

module.exports = { DynamoUserLocationStore };
