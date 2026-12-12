/**
 * PORT_CONTRACTS.md 1절 · #115 · #47. USER_TABLE의 프로필 행(sort_key=USER_INFO_ITEM)을 다룬다.
 * 프로필 설정 기본값은 기존 getProfile과 일치시킨다. Cognito 호출은 이 어댑터의 책임이 아니다.
 */
const { GetCommand, PutCommand, QueryCommand, UpdateCommand } = require('@aws-sdk/lib-dynamodb');

const { NotFoundError } = require('../../shared/errors');
const {
  PROFILE_SORT_KEY,
  accountOf,
  mutableChangesOf,
  profileOf,
  profileRowOf,
  settingsOf,
} = require('../../shared/profile');

/** AS-IS login(src/services/authService.js)이 쓰는 USER_TABLE의 이메일 GSI. */
const EMAIL_INDEX = 'EmailIndex';
const PROFILE_EXISTS = 'attribute_exists(user_id)';

const isConditionFailure = (error) => error?.name === 'ConditionalCheckFailedException';

class DynamoUserProfileStore {
  constructor({ client, tableName }) {
    if (!tableName) throw new Error('DynamoUserProfileStore requires tableName');
    this.client = client;
    this.tableName = tableName;
  }

  keyOf(userId) {
    return { user_id: userId, sort_key: PROFILE_SORT_KEY };
  }

  async get(userId) {
    const { Item } = await this.client.send(
      new GetCommand({ TableName: this.tableName, Key: this.keyOf(userId) }),
    );
    return Item ? profileOf(Item) : null;
  }

  /** EmailIndex의 첫 행을 AS-IS login 응답의 user 모양으로 돌려준다. 없으면 null. */
  async findByEmail(email) {
    const { Items } = await this.client.send(
      new QueryCommand({
        TableName: this.tableName,
        IndexName: EMAIL_INDEX,
        KeyConditionExpression: 'email = :email',
        ExpressionAttributeValues: { ':email': email },
      }),
    );
    return Items && Items.length > 0 ? accountOf(Items[0]) : null;
  }

  /** 행이 없을 때만 쓴다. 이미 있으면 덮어쓰지 않고 저장된 프로필을 강한 일관성 읽기로 돌려준다. */
  async create(profile) {
    const Item = profileRowOf(profile);
    try {
      await this.client.send(
        new PutCommand({
          TableName: this.tableName,
          Item,
          ConditionExpression: 'attribute_not_exists(user_id)',
        }),
      );
      return profileOf(Item);
    } catch (error) {
      if (!isConditionFailure(error)) throw error;
    }
    const { Item: stored } = await this.client.send(
      new GetCommand({
        TableName: this.tableName,
        Key: this.keyOf(Item.user_id),
        ConsistentRead: true,
      }),
    );
    if (!stored) throw new Error(`profile ${Item.user_id} exists but could not be read`);
    return profileOf(stored);
  }

  async update({ userId, changes, at = new Date().toISOString() }) {
    const allowed = { ...mutableChangesOf(changes), updated_at: at };
    const fields = Object.keys(allowed);
    try {
      const { Attributes } = await this.client.send(
        new UpdateCommand({
          TableName: this.tableName,
          Key: this.keyOf(userId),
          UpdateExpression: `SET ${fields.map((_, i) => `#f${i} = :v${i}`).join(', ')}`,
          ExpressionAttributeNames: Object.fromEntries(fields.map((field, i) => [`#f${i}`, field])),
          ExpressionAttributeValues: Object.fromEntries(
            fields.map((field, i) => [`:v${i}`, allowed[field]]),
          ),
          ConditionExpression: PROFILE_EXISTS,
          ReturnValues: 'ALL_NEW',
        }),
      );
      return settingsOf(Attributes);
    } catch (error) {
      if (isConditionFailure(error))
        throw new NotFoundError(`profile ${userId} not found`, { cause: error });
      throw error;
    }
  }

  /** AS-IS withdraw와 같이 is_active와 deleted_at만 바꾼다. 없는 사용자는 만들지 않는다. */
  async deactivate({ userId, at }) {
    try {
      const { Attributes } = await this.client.send(
        new UpdateCommand({
          TableName: this.tableName,
          Key: this.keyOf(userId),
          UpdateExpression: 'SET is_active = :active, deleted_at = :deletedAt',
          ExpressionAttributeValues: { ':active': false, ':deletedAt': at },
          ConditionExpression: PROFILE_EXISTS,
          ReturnValues: 'ALL_NEW',
        }),
      );
      return { ...profileOf(Attributes), is_active: false, deleted_at: at };
    } catch (error) {
      if (isConditionFailure(error))
        throw new NotFoundError(`profile ${userId} not found`, { cause: error });
      throw error;
    }
  }
}

module.exports = { DynamoUserProfileStore, EMAIL_INDEX };
