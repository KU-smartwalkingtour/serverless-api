/**
 * #49 추가 포트의 DynamoDB 구현에 메모리 구현과 같은 계약을 적용한다 (QR1.3).
 * AWS 대신 aws-sdk-client-mock 위의 가짜 테이블이 조건식·갱신식(숫자 증가 포함)을 실제로 평가한다.
 * 테이블 키는 sst.config.ts의 USER_TABLE·USER_COURSE·AUTH_DATA_TABLE과 같다(user_id, sort_key).
 * #57: WalkLog는 USER_COURSE(WALK#, STATS)에 트랜잭션으로 쓰고 USER_TABLE의 옛 누적값을 읽는다.
 * 같은 클라이언트에 두 테이블을 붙여(createFakeTables) 핸들러와 같은 조립으로 검사한다.
 */
const { DynamoDBClient, TransactionCanceledException } = require('@aws-sdk/client-dynamodb');
const {
  DynamoDBDocumentClient,
  GetCommand,
  TransactWriteCommand,
  UpdateCommand,
} = require('@aws-sdk/lib-dynamodb');
const {
  DynamoWalkLog,
  WalkLogContentionError,
} = require('data-access/adapters/dynamo/DynamoWalkLog');
const { DynamoUserLocationStore } = require('data-access/adapters/dynamo/DynamoUserLocationStore');
const { DynamoAuthTokenStore } = require('data-access/adapters/dynamo/DynamoAuthTokenStore');
const {
  DynamoPasswordCredentialStore,
} = require('data-access/adapters/dynamo/DynamoPasswordCredentialStore');
const { describeUserActivityPortsContract } = require('./userActivityPorts.contract');
const { describeWalkLogContract } = require('./walkLog.contract');
const { createFakeTable, createFakeTables } = require('./support/fakeDynamoTable');

const USER_TABLE = 'ku-swt-test-USER_TABLE';
const USER_COURSE_TABLE = 'ku-swt-test-USER_COURSE';
const AUTH_TABLE = 'ku-swt-test-AUTH_DATA_TABLE';
const primaryIndex = { hashKey: 'user_id', rangeKey: 'sort_key' };
// sst.config.ts의 USER_COURSE GSI. WALK#·STATS 항목이 여기에 섞이지 않는지 본다.
const userCourseIndexes = {
  usercourse_saved_at_index: { hashKey: 'user_id', rangeKey: 'saved_at' },
  usercourse_updated_at_index: { hashKey: 'user_id', rangeKey: 'updated_at' },
};
const noSleep = async () => {};

/** USER_TABLE과 USER_COURSE를 한 클라이언트에 붙인다(핸들러의 docClient 하나와 같다). */
const makeUserDb = () => {
  const client = DynamoDBDocumentClient.from(new DynamoDBClient({ region: 'ap-northeast-2' }));
  const db = createFakeTables({
    client,
    tables: {
      [USER_TABLE]: { primaryIndex },
      [USER_COURSE_TABLE]: { primaryIndex, globalIndexes: userCourseIndexes },
    },
  });
  const walkLog = (options = {}) =>
    new DynamoWalkLog({
      client,
      tableName: USER_COURSE_TABLE,
      legacyTableName: USER_TABLE,
      sleep: noSleep,
      ...options,
    });
  return {
    client,
    db,
    users: db.table(USER_TABLE),
    userCourse: db.table(USER_COURSE_TABLE),
    walkLog,
  };
};

const statsOf = (userCourse, userId) =>
  userCourse.items().find((item) => item.user_id === userId && item.sort_key === 'STATS');

const makeHarness = ({ pageSize } = {}) => {
  const authClient = DynamoDBDocumentClient.from(new DynamoDBClient({ region: 'ap-northeast-2' }));
  const { client: userClient, db, users, userCourse, walkLog } = makeUserDb();
  const auth = createFakeTable({
    client: authClient,
    tableName: AUTH_TABLE,
    primaryIndex,
    pageSize,
  });
  const byKey = (a, b) => a.sort_key.localeCompare(b.sort_key);
  return {
    db,
    users,
    userCourse,
    auth,
    walkLog: walkLog(),
    userLocationStore: new DynamoUserLocationStore({ client: userClient, tableName: USER_TABLE }),
    authTokenStore: new DynamoAuthTokenStore({ client: authClient, tableName: AUTH_TABLE }),
    passwordCredentialStore: new DynamoPasswordCredentialStore({
      client: authClient,
      tableName: AUTH_TABLE,
    }),
    seed: {
      activity: (row) => users.put({ ...row, sort_key: 'USER_ACTIVITY_ITEM' }),
      stats: (row) => userCourse.put({ ...row, sort_key: 'STATS' }),
      token: (row) => auth.put(row),
      password: (row) => auth.put(row),
    },
    inspect: {
      activity: (userId) =>
        users
          .items()
          .find((item) => item.user_id === userId && item.sort_key === 'USER_ACTIVITY_ITEM'),
      stats: (userId) => statsOf(userCourse, userId),
      tokens: (userId) =>
        auth
          .items()
          .filter((item) => item.user_id === userId)
          .sort(byKey),
    },
    cleanup: () => {
      db.restore();
      auth.restore();
      userClient.destroy();
      authClient.destroy();
    },
  };
};

describeUserActivityPortsContract('DynamoDB 구현 (SDK mock)', makeHarness);
// 토큰 조회가 1MB 한도로 여러 페이지에 걸쳐도 모두 폐기한다.
describeUserActivityPortsContract('DynamoDB 구현 (SDK mock, 페이지 1건)', () =>
  makeHarness({ pageSize: 1 }),
);

describeWalkLogContract(
  'DynamoWalkLog (SDK mock)',
  () => {
    const { client, db, userCourse, walkLog } = makeUserDb();
    return {
      store: walkLog(),
      inspect: {
        walkCount: async (userId, requestId) =>
          userCourse
            .items()
            .filter((item) => item.user_id === userId && item.sort_key === `WALK#${requestId}`)
            .length,
        totalKm: async (userId) => statsOf(userCourse, userId)?.total_walk_distance_km ?? 0,
      },
      simulate: {
        failNextWrite: () =>
          db.failNextTransaction(
            Object.assign(new Error('Throughput exceeds the current capacity'), {
              name: 'ProvisionedThroughputExceededException',
            }),
          ),
      },
      cleanup: () => {
        db.restore();
        client.destroy();
      },
    };
  },
  'dynamo',
);

const canceled = (...codes) =>
  new TransactionCanceledException({
    message: 'Transaction cancelled',
    CancellationReasons: codes.map((Code) => ({ Code })),
    $metadata: {},
  });

describe('#57 DynamoWalkLog의 요청 모양과 재시도', () => {
  let harness;
  beforeEach(() => {
    harness = makeHarness();
  });
  afterEach(() => harness.cleanup());
  const transactInputs = () =>
    harness.db.mock.commandCalls(TransactWriteCommand).map((call) => call.args[0].input);
  const walk = (requestId, km, walkedAt = '2026-12-01T09:00:00.000Z') => ({
    userId: 'u',
    requestId,
    km,
    walkedAt,
  });

  test('처음 기록: WALK# Put(없을 때만)과 STATS Update(항목 없을 때만)를 한 트랜잭션으로 보낸다', async () => {
    await harness.walkLog.recordOnce(walk('k1', 2));
    expect(transactInputs()).toEqual([
      {
        TransactItems: [
          {
            Put: {
              TableName: USER_COURSE_TABLE,
              Item: {
                user_id: 'u',
                sort_key: 'WALK#k1',
                request_id: 'k1',
                distance_km: 2,
                walked_at: '2026-12-01T09:00:00.000Z',
                new_total: 2,
              },
              ConditionExpression: 'attribute_not_exists(sort_key)',
            },
          },
          {
            Update: {
              TableName: USER_COURSE_TABLE,
              Key: { user_id: 'u', sort_key: 'STATS' },
              UpdateExpression:
                'SET total_walk_distance_km = :total, last_walked_at = :at, version = :next',
              ConditionExpression: 'attribute_not_exists(sort_key)',
              ExpressionAttributeValues: {
                ':total': 2,
                ':at': '2026-12-01T09:00:00.000Z',
                ':next': 1,
              },
            },
          },
        ],
      },
    ]);
  });

  test('두 번째 기록부터 STATS는 읽은 version 그대로일 때만 갱신한다', async () => {
    await harness.walkLog.recordOnce(walk('k1', 2));
    await harness.walkLog.recordOnce(walk('k2', 1));
    const update = transactInputs()[1].TransactItems[1].Update;
    expect(update.ConditionExpression).toBe('version = :version');
    expect(update.ExpressionAttributeValues).toEqual({
      ':total': 3,
      ':at': '2026-12-01T09:00:00.000Z',
      ':next': 2,
      ':version': 1,
    });
  });

  test('WALK#·STATS 항목에는 GSI 정렬 키(saved_at·updated_at)가 없어 관심·최근 코스 인덱스에 섞이지 않는다', async () => {
    await harness.walkLog.recordOnce(walk('k1', 2));
    for (const item of harness.userCourse.items()) {
      expect(item).not.toHaveProperty('saved_at');
      expect(item).not.toHaveProperty('updated_at');
    }
  });

  test('STATS가 있으면 USER_TABLE을 읽지 않고, 읽기는 모두 강한 일관성이다', async () => {
    await harness.walkLog.recordOnce(walk('k1', 2));
    harness.db.mock.resetHistory();
    await harness.walkLog.recordOnce(walk('k2', 1));
    await harness.walkLog.getStats('u');
    const gets = harness.db.mock.commandCalls(GetCommand).map((call) => call.args[0].input);
    expect(gets.map((input) => input.TableName)).toEqual([USER_COURSE_TABLE, USER_COURSE_TABLE]);
    expect(gets.every((input) => input.ConsistentRead === true)).toBe(true);
  });

  test('TransactionConflict(동시 트랜잭션)는 다시 읽고 재시도해 한 번만 반영한다', async () => {
    harness.db.failNextTransaction(canceled('TransactionConflict', 'None'));
    await expect(harness.walkLog.recordOnce(walk('k1', 2))).resolves.toEqual({ new_total: 2 });
    expect(transactInputs()).toHaveLength(2);
    expect(statsOf(harness.userCourse, 'u')).toMatchObject({ total_walk_distance_km: 2 });
  });

  test('STATS 다툼이 maxAttempts 동안 풀리지 않으면 아무것도 쓰지 않고 WalkLogContentionError', async () => {
    const store = makeUserDb();
    try {
      const walkLog = store.walkLog({ maxAttempts: 3 });
      for (let i = 0; i < 3; i += 1)
        store.db.failNextTransaction(canceled('None', 'ConditionalCheckFailed'));
      await expect(walkLog.recordOnce(walk('k1', 2))).rejects.toBeInstanceOf(
        WalkLogContentionError,
      );
      expect(store.userCourse.items()).toEqual([]);
    } finally {
      store.db.restore();
      store.client.destroy();
    }
  });

  test('트랜잭션 취소가 아닌 오류와 읽기 오류는 바꾸지 않고 그대로 전파한다', async () => {
    const error = Object.assign(new Error('처리량 초과'), {
      name: 'ProvisionedThroughputExceededException',
    });
    harness.db.failNextTransaction(error);
    await expect(harness.walkLog.recordOnce(walk('k1', 1))).rejects.toBe(error);
    harness.db.mock.on(GetCommand).rejects(error);
    await expect(harness.walkLog.getStats('u')).rejects.toBe(error);
  });

  test('생성자는 두 테이블 이름을 모두 요구한다', () => {
    expect(() => new DynamoWalkLog({ client: {}, tableName: 't' })).toThrow('legacyTableName');
    expect(() => new DynamoWalkLog({ client: {}, legacyTableName: 'l' })).toThrow('tableName');
  });
});

describe('#49 DynamoDB 구현의 요청 모양', () => {
  let harness;
  beforeEach(() => {
    harness = makeHarness();
  });
  afterEach(() => harness.cleanup());
  const inputs = (table, command) =>
    table.mock.commandCalls(command).map((call) => call.args[0].input);

  test('비밀번호 행은 AUTH_DATA의 PASSWORD_ITEM 키로 읽고 쓴다', async () => {
    const { passwordCredentialStore: store, auth } = harness;
    await store.updateHash({ userId: 'u', passwordHash: 'h', at: '2026-12-01T09:00:00.000Z' });
    await store.getHash('u');
    const key = { user_id: 'u', sort_key: 'PASSWORD_ITEM' };
    expect(inputs(auth, UpdateCommand)).toEqual([
      expect.objectContaining({
        TableName: AUTH_TABLE,
        Key: key,
        UpdateExpression: 'set password_hash = :hash, updated_at = :now',
      }),
    ]);
    expect(inputs(auth, GetCommand)).toEqual([{ TableName: AUTH_TABLE, Key: key }]);
  });
});
