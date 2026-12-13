/**
 * #49 추가 포트의 DynamoDB 구현에 메모리 구현과 같은 계약을 적용한다 (QR1.3).
 * AWS 대신 aws-sdk-client-mock 위의 가짜 테이블이 조건식·갱신식(숫자 증가 포함)을 실제로 평가한다.
 * 테이블 키는 sst.config.ts의 USER_TABLE·AUTH_DATA_TABLE과 같다(user_id, sort_key).
 */
const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
const { DynamoDBDocumentClient, GetCommand, UpdateCommand } = require('@aws-sdk/lib-dynamodb');
const { DynamoWalkLog } = require('data-access/adapters/dynamo/DynamoWalkLog');
const { DynamoUserLocationStore } = require('data-access/adapters/dynamo/DynamoUserLocationStore');
const { DynamoAuthTokenStore } = require('data-access/adapters/dynamo/DynamoAuthTokenStore');
const {
  DynamoPasswordCredentialStore,
} = require('data-access/adapters/dynamo/DynamoPasswordCredentialStore');
const { describeUserActivityPortsContract } = require('./userActivityPorts.contract');
const { createFakeTable } = require('./support/fakeDynamoTable');

const USER_TABLE = 'ku-swt-test-USER_TABLE';
const AUTH_TABLE = 'ku-swt-test-AUTH_DATA_TABLE';
const primaryIndex = { hashKey: 'user_id', rangeKey: 'sort_key' };

const makeHarness = ({ pageSize } = {}) => {
  const userClient = DynamoDBDocumentClient.from(new DynamoDBClient({ region: 'ap-northeast-2' }));
  const authClient = DynamoDBDocumentClient.from(new DynamoDBClient({ region: 'ap-northeast-2' }));
  const users = createFakeTable({ client: userClient, tableName: USER_TABLE, primaryIndex });
  const auth = createFakeTable({
    client: authClient,
    tableName: AUTH_TABLE,
    primaryIndex,
    pageSize,
  });
  const byKey = (a, b) => a.sort_key.localeCompare(b.sort_key);
  return {
    users,
    auth,
    walkLog: new DynamoWalkLog({ client: userClient, tableName: USER_TABLE }),
    userLocationStore: new DynamoUserLocationStore({ client: userClient, tableName: USER_TABLE }),
    authTokenStore: new DynamoAuthTokenStore({ client: authClient, tableName: AUTH_TABLE }),
    passwordCredentialStore: new DynamoPasswordCredentialStore({
      client: authClient,
      tableName: AUTH_TABLE,
    }),
    seed: {
      activity: (row) => users.put({ ...row, sort_key: 'USER_ACTIVITY_ITEM' }),
      token: (row) => auth.put(row),
      password: (row) => auth.put(row),
    },
    inspect: {
      activity: (userId) =>
        users
          .items()
          .find((item) => item.user_id === userId && item.sort_key === 'USER_ACTIVITY_ITEM'),
      tokens: (userId) =>
        auth
          .items()
          .filter((item) => item.user_id === userId)
          .sort(byKey),
    },
    cleanup: () => {
      users.restore();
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

describe('#49 DynamoDB 구현의 요청 모양', () => {
  let harness;
  beforeEach(() => {
    harness = makeHarness();
  });
  afterEach(() => harness.cleanup());
  const inputs = (table, command) =>
    table.mock.commandCalls(command).map((call) => call.args[0].input);

  test('WalkLog.record는 기존 logWalk와 같은 원자적 증가에 손상 방지 조건만 더한다', async () => {
    await harness.walkLog.record({ userId: 'u', km: 2, at: '2026-12-01T09:00:00.000Z' });
    expect(inputs(harness.users, UpdateCommand)).toEqual([
      {
        TableName: USER_TABLE,
        Key: { user_id: 'u', sort_key: 'USER_ACTIVITY_ITEM' },
        UpdateExpression:
          'set total_walk_distance_km = if_not_exists(total_walk_distance_km, :zero) + :val, updated_at = :now',
        ConditionExpression:
          'attribute_not_exists(total_walk_distance_km) OR total_walk_distance_km >= :zero',
        ExpressionAttributeValues: { ':val': 2, ':zero': 0, ':now': '2026-12-01T09:00:00.000Z' },
        ReturnValues: 'UPDATED_NEW',
      },
    ]);
  });

  test('조건 실패가 아닌 오류는 DataIntegrityError로 바꾸지 않고 그대로 전파한다', async () => {
    const error = Object.assign(new Error('처리량 초과'), {
      name: 'ProvisionedThroughputExceededException',
    });
    harness.users.mock.on(UpdateCommand).rejects(error);
    harness.users.mock.on(GetCommand).rejects(error);
    await expect(
      harness.walkLog.record({ userId: 'u', km: 1, at: '2026-12-01T09:00:00.000Z' }),
    ).rejects.toBe(error);
    await expect(harness.walkLog.getStats('u')).rejects.toBe(error);
  });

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
