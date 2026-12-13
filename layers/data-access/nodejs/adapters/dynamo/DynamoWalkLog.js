/**
 * PORT_CONTRACTS.md 1절 · #115 · #49 · #57 (D10, QR2.1, P3 1절).
 *
 * USER_COURSE(tableName)에 걷기 한 번을 WALK#<requestId> 항목으로, 누적 거리를 STATS 항목으로 둔다.
 * 둘을 TransactWriteItems 하나로 쓴다.
 *   1) Put    WALK#<requestId>  조건: attribute_not_exists(sort_key)        → 재전송이면 실패
 *   2) Update STATS             조건: 읽은 상태 그대로(statsConditionOf) → 다른 걷기가 끼어들면 실패
 * 2)는 읽은 누적값 + km를 그대로 쓰고, 그 값(new_total)을 1)에도 저장한다. 재전송은 저장된 new_total로 처음과
 * 같은 응답을 돌려준다(그 사이 다른 걷기가 있어도 같다).
 *
 * 트랜잭션이 취소되면 CancellationReasons로 원인을 나눈다.
 *   - 1) 조건 실패: 이미 기록된 요청이다. WALK#를 강한 일관성으로 읽어 거리가 같으면 저장된 응답, 다르면 ConflictError.
 *   - 2) 조건 실패 또는 TransactionConflict(동시 트랜잭션): 상태를 다시 읽고 maxAttempts까지 재시도한다.
 *
 * STATS가 없으면 USER_TABLE(legacyTableName)의 옛 활동 행(USER_ACTIVITY_ITEM) 누적값을 읽어 이어 더한다.
 * 옛 행에는 쓰지 않는다(위치는 UserLocationStore가 계속 쓴다).
 *
 * WALK#·STATS 항목에는 saved_at·updated_at 속성을 두지 않는다. USER_COURSE의 GSI 두 개가 그 속성을 정렬 키로
 * 쓰므로, 넣으면 관심·최근 코스 인덱스에 섞인다. 시각은 walked_at·last_walked_at에 둔다.
 */
const { GetCommand, TransactWriteCommand } = require('@aws-sdk/lib-dynamodb');

const { DataIntegrityError } = require('../../shared/errors');
const {
  ACTIVITY_SORT_KEY,
  STATS_SORT_KEY,
  isValidTotal,
  replayOf,
  requireWalk,
  statsView,
  walkSortKey,
  walkStateOf,
} = require('../../shared/walk');

const DEFAULT_MAX_ATTEMPTS = 5;
const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** 트랜잭션 취소 사유 코드 배열. 트랜잭션 취소가 아니면 null. */
const cancellationCodesOf = (error) =>
  error?.name === 'TransactionCanceledException' && Array.isArray(error.CancellationReasons)
    ? error.CancellationReasons.map((reason) => reason?.Code ?? 'None')
    : null;

const RETRYABLE = new Set(['ConditionalCheckFailed', 'TransactionConflict']);

/**
 * STATS 갱신 조건: 읽은 뒤 아무도 바꾸지 않았을 때만 쓴다.
 * - 없었음: 여전히 없을 때
 * - version 있음: 같은 version일 때
 * - version 없음(#69에서 손으로 옮긴 항목): 여전히 version이 없을 때. 첫 기록이 version 1을 붙인다.
 */
const statsConditionOf = (state) => {
  if (!state.exists) return 'attribute_not_exists(sort_key)';
  if (state.versioned) return 'version = :version';
  return 'attribute_exists(sort_key) AND attribute_not_exists(version)';
};

/** STATS 다툼이 maxAttempts 동안 풀리지 않았다. 쓰기는 하나도 반영되지 않았다. */
class WalkLogContentionError extends Error {
  constructor(message, options) {
    super(message, options);
    this.name = 'WalkLogContentionError';
  }
}

class DynamoWalkLog {
  /**
   * @param {object} options
   * @param {object} options.client  DynamoDBDocumentClient
   * @param {string} options.tableName  USER_COURSE 테이블(WALK#, STATS)
   * @param {string} options.legacyTableName  USER_TABLE 테이블(옛 누적값 읽기 전용)
   * @param {number} [options.maxAttempts]
   * @param {(ms:number)=>Promise<void>} [options.sleep]  재시도 사이 대기(테스트에서 바꾼다)
   */
  constructor({
    client,
    tableName,
    legacyTableName,
    maxAttempts = DEFAULT_MAX_ATTEMPTS,
    sleep = defaultSleep,
  }) {
    if (!tableName) throw new Error('DynamoWalkLog requires tableName');
    if (!legacyTableName) throw new Error('DynamoWalkLog requires legacyTableName');
    this.client = client;
    this.tableName = tableName;
    this.legacyTableName = legacyTableName;
    this.maxAttempts = maxAttempts;
    this.sleep = sleep;
  }

  async #readStats(userId) {
    const { Item } = await this.client.send(
      new GetCommand({
        TableName: this.tableName,
        Key: { user_id: userId, sort_key: STATS_SORT_KEY },
        ConsistentRead: true,
      }),
    );
    return Item;
  }

  async #readLegacy(userId) {
    const { Item } = await this.client.send(
      new GetCommand({
        TableName: this.legacyTableName,
        Key: { user_id: userId, sort_key: ACTIVITY_SORT_KEY },
        ConsistentRead: true,
      }),
    );
    return Item;
  }

  async #readWalk(userId, requestId) {
    const { Item } = await this.client.send(
      new GetCommand({
        TableName: this.tableName,
        Key: { user_id: userId, sort_key: walkSortKey(requestId) },
        ConsistentRead: true,
      }),
    );
    return Item;
  }

  /** STATS가 있으면 그것만, 없으면 옛 활동 행까지 읽는다. */
  async #state(userId) {
    const stats = await this.#readStats(userId);
    const legacy = stats ? undefined : await this.#readLegacy(userId);
    return walkStateOf({ stats, legacy }, userId);
  }

  async getStats(userId) {
    return statsView(await this.#state(userId), userId);
  }

  async recordOnce(walk) {
    requireWalk(walk);
    const { userId, requestId, km, walkedAt } = walk;
    let lastError;
    for (let attempt = 1; attempt <= this.maxAttempts; attempt += 1) {
      const state = await this.#state(userId);
      const newTotal = state.totalKm + km;
      if (!isValidTotal(newTotal)) {
        throw new DataIntegrityError(`user ${userId}: new total ${newTotal} is not valid`);
      }
      try {
        await this.client.send(
          new TransactWriteCommand({
            TransactItems: [
              {
                Put: {
                  TableName: this.tableName,
                  Item: {
                    user_id: userId,
                    sort_key: walkSortKey(requestId),
                    request_id: requestId,
                    distance_km: km,
                    walked_at: walkedAt,
                    new_total: newTotal,
                  },
                  ConditionExpression: 'attribute_not_exists(sort_key)',
                },
              },
              {
                Update: {
                  TableName: this.tableName,
                  Key: { user_id: userId, sort_key: STATS_SORT_KEY },
                  UpdateExpression:
                    'SET total_walk_distance_km = :total, last_walked_at = :at, version = :next',
                  ConditionExpression: statsConditionOf(state),
                  ExpressionAttributeValues: {
                    ':total': newTotal,
                    ':at': walkedAt,
                    ':next': state.version + 1,
                    ...(state.versioned && { ':version': state.version }),
                  },
                },
              },
            ],
          }),
        );
        return { new_total: newTotal };
      } catch (error) {
        const codes = cancellationCodesOf(error);
        if (!codes) throw error;
        if (codes[0] === 'ConditionalCheckFailed') {
          const stored = await this.#readWalk(userId, requestId);
          if (!stored) throw error;
          return replayOf(stored, { requestId, km });
        }
        if (!codes.some((code) => RETRYABLE.has(code))) throw error;
        lastError = error;
        if (attempt < this.maxAttempts) await this.sleep(10 * attempt + Math.random() * 10);
      }
    }
    throw new WalkLogContentionError(
      `user ${userId}: walk ${requestId} not recorded after ${this.maxAttempts} attempts`,
      { cause: lastError },
    );
  }
}

module.exports = { DynamoWalkLog, WalkLogContentionError };
