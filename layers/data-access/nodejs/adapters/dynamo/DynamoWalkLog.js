/**
 * PORT_CONTRACTS.md 1절 · #115 · #49. USER_TABLE의 활동 행(sort_key=USER_ACTIVITY_ITEM)을 다룬다.
 * 활동 항목이 없어도 기존 통계와 같은 초기값을 반환하고, 손상된 누적값은 오류로 드러낸다(shared/walk.js).
 * recordOnce(트랜잭션·멱등)는 #57에서 구현한다. 지금은 메모리 계약만 있다.
 */
const { GetCommand, UpdateCommand } = require('@aws-sdk/lib-dynamodb');

const { DataIntegrityError } = require('../../shared/errors');
const { ACTIVITY_SORT_KEY, isValidTotal, requireKm, statsOf } = require('../../shared/walk');

const isConditionFailure = (error) => error?.name === 'ConditionalCheckFailedException';

class DynamoWalkLog {
  constructor({ client, tableName }) {
    if (!tableName) throw new Error('DynamoWalkLog requires tableName');
    this.client = client;
    this.tableName = tableName;
  }

  keyOf(userId) {
    return { user_id: userId, sort_key: ACTIVITY_SORT_KEY };
  }

  async getStats(userId) {
    const { Item } = await this.client.send(
      new GetCommand({ TableName: this.tableName, Key: this.keyOf(userId) }),
    );
    return statsOf(Item, userId);
  }

  /**
   * #49 임시 메서드. 기존 logWalk와 같은 원자적 증가에 조건을 더했다.
   * 누적값 속성이 없으면 0에서 시작하고, 0 이상 숫자일 때만 더한다. 음수·문자열·명시적 NULL이면 아무것도 쓰지 않고
   * DataIntegrityError를 던진다(DynamoDB에서 타입이 다른 비교는 거짓이다).
   */
  async record({ userId, km, at }) {
    requireKm(km);
    let result;
    try {
      result = await this.client.send(
        new UpdateCommand({
          TableName: this.tableName,
          Key: this.keyOf(userId),
          UpdateExpression:
            'set total_walk_distance_km = if_not_exists(total_walk_distance_km, :zero) + :val, updated_at = :now',
          ConditionExpression:
            'attribute_not_exists(total_walk_distance_km) OR total_walk_distance_km >= :zero',
          ExpressionAttributeValues: { ':val': km, ':zero': 0, ':now': at },
          ReturnValues: 'UPDATED_NEW',
        }),
      );
    } catch (error) {
      if (isConditionFailure(error)) {
        throw new DataIntegrityError(`user ${userId}: total_walk_distance_km is corrupted`, {
          cause: error,
        });
      }
      throw error;
    }
    const newTotal = result.Attributes?.total_walk_distance_km;
    if (!isValidTotal(newTotal)) {
      throw new DataIntegrityError(
        `user ${userId}: unexpected new total ${JSON.stringify(newTotal)}`,
      );
    }
    return { new_total: newTotal };
  }
}

module.exports = { DynamoWalkLog };
