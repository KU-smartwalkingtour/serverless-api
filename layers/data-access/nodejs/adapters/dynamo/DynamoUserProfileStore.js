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
/** #59: 프로필이 있고 아직 활성이다(is_active가 없던 옛 행도 활성으로 본다). AND가 OR보다 먼저 묶인다. */
const ACTIVE_PROFILE = `${PROFILE_EXISTS} AND attribute_not_exists(is_active) OR ${PROFILE_EXISTS} AND is_active = :active`;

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

  /**
   * AS-IS withdraw와 같이 is_active와 deleted_at만 바꾼다. 없는 사용자는 만들지 않는다.
   * #59 · D12: 이미 탈퇴한 프로필이면 쓰지 않고 처음 deleted_at을 그대로 돌려준다(재호출 멱등).
   * 활성 프로필(is_active가 true이거나 없음)일 때만 쓰는 조건부 Update 한 번이다.
   * 조건이 실패하면 강한 일관성 읽기로 "없음"과 "이미 탈퇴"를 가른다.
   */
  async deactivate({ userId, at }) {
    try {
      return await this.#markWithdrawn(userId, at, ACTIVE_PROFILE);
    } catch (error) {
      if (!isConditionFailure(error)) throw error;
      const Item = await this.#readRow(userId);
      if (!Item) throw new NotFoundError(`profile ${userId} not found`, { cause: error });
      if (Item.is_active === false) {
        return { ...profileOf(Item), is_active: false, deleted_at: Item.deleted_at ?? null };
      }
      // is_active가 true·false가 아닌 값인 옛 행은 기존처럼 덮어쓴다.
      return this.#markWithdrawn(userId, at, PROFILE_EXISTS);
    }
  }

  /** #59: 로그인 보정 경로가 쓴다. 프로필이 탈퇴 상태(is_active === false)인지. 프로필이 없으면 false. */
  async isWithdrawn(userId) {
    const Item = await this.#readRow(userId);
    return Item?.is_active === false;
  }

  async #readRow(userId) {
    const { Item } = await this.client.send(
      new GetCommand({ TableName: this.tableName, Key: this.keyOf(userId), ConsistentRead: true }),
    );
    return Item;
  }

  async #markWithdrawn(userId, at, condition) {
    const { Attributes } = await this.client.send(
      new UpdateCommand({
        TableName: this.tableName,
        Key: this.keyOf(userId),
        UpdateExpression: 'SET is_active = :inactive, deleted_at = :deletedAt',
        ExpressionAttributeValues: {
          ':inactive': false,
          ':deletedAt': at,
          ...(condition === ACTIVE_PROFILE && { ':active': true }),
        },
        ConditionExpression: condition,
        ReturnValues: 'ALL_NEW',
      }),
    );
    return { ...profileOf(Attributes), is_active: false, deleted_at: at };
  }
}

module.exports = { DynamoUserProfileStore, EMAIL_INDEX };
