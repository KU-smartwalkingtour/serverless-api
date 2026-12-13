/**
 * #47 · DynamoUserProfileStore에 UserProfileStore 계약을 적용한다.
 * AWS 대신 aws-sdk-client-mock으로 USER_TABLE 한 개를 흉내 낸다(QR1.3).
 * 가짜 테이블은 어댑터가 보낸 조건식·인덱스·갱신식을 해석해 상태를 바꾸므로
 * 계약 결과가 실제 명령 입력에 달려 있다. 명령 모양은 아래 [DynamoDB 전용] 검사가 따로 고정한다.
 */
const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
const {
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
  UpdateCommand,
} = require('@aws-sdk/lib-dynamodb');
const { mockClient } = require('aws-sdk-client-mock');
const {
  DynamoUserProfileStore,
  EMAIL_INDEX,
} = require('data-access/adapters/dynamo/DynamoUserProfileStore');
const { describeUserProfileStoreContract } = require('./userProfileStore.contract');
const { DYNAMO_ONLY } = require('./support/contract');

const TABLE = 'users-contract';
const mock = mockClient(DynamoDBDocumentClient);
const client = DynamoDBDocumentClient.from(new DynamoDBClient({ region: 'ap-northeast-2' }));
const inputs = (command) => mock.commandCalls(command).map((call) => call.args[0].input);

const conditionFailed = () =>
  Object.assign(new Error('The conditional request failed'), {
    name: 'ConditionalCheckFailedException',
  });

/** 어댑터가 쓰는 명령만 해석하는 USER_TABLE 흉내. 모르는 식이 오면 실패해 조용한 통과를 막는다. */
function fakeUserTable() {
  const rows = new Map();
  const keyOf = ({ user_id, sort_key }) => `${user_id}|${sort_key}`;
  const checkTable = (input) => {
    if (input.TableName !== TABLE) throw new Error(`unexpected table ${input.TableName}`);
  };
  const exists = (input) => {
    if (input.ConditionExpression === 'attribute_exists(user_id)') return true;
    if (input.ConditionExpression === 'attribute_not_exists(user_id)') return false;
    throw new Error(`unexpected condition ${input.ConditionExpression}`);
  };

  mock.on(GetCommand).callsFake((input) => {
    checkTable(input);
    const row = rows.get(keyOf(input.Key));
    return row ? { Item: structuredClone(row) } : {};
  });
  mock.on(PutCommand).callsFake((input) => {
    checkTable(input);
    const key = keyOf(input.Item);
    if (exists(input) !== rows.has(key)) throw conditionFailed();
    rows.set(key, structuredClone(input.Item));
    return {};
  });
  mock.on(UpdateCommand).callsFake((input) => {
    checkTable(input);
    const key = keyOf(input.Key);
    if (exists(input) !== rows.has(key)) throw conditionFailed();
    const match = /^SET (.+)$/.exec(input.UpdateExpression);
    if (!match) throw new Error(`unexpected update ${input.UpdateExpression}`);
    const row = { ...rows.get(key) };
    for (const clause of match[1].split(', ')) {
      const [name, value] = clause.split(' = ');
      const field = input.ExpressionAttributeNames?.[name] ?? name;
      if (!(value in input.ExpressionAttributeValues)) throw new Error(`missing ${value}`);
      row[field] = structuredClone(input.ExpressionAttributeValues[value]);
    }
    rows.set(key, row);
    return input.ReturnValues === 'ALL_NEW' ? { Attributes: structuredClone(row) } : {};
  });
  mock.on(QueryCommand).callsFake((input) => {
    checkTable(input);
    if (input.IndexName !== EMAIL_INDEX || input.KeyConditionExpression !== 'email = :email') {
      throw new Error(`unexpected query ${input.IndexName} ${input.KeyConditionExpression}`);
    }
    const email = input.ExpressionAttributeValues[':email'];
    return {
      Items: [...rows.values()]
        .filter((row) => row.email === email)
        .map((row) => structuredClone(row)),
    };
  });
  return rows;
}

beforeEach(() => {
  mock.reset();
  mock.onAnyCommand().rejects(new Error('예상하지 않은 명령'));
});
afterAll(() => {
  mock.restore();
  client.destroy();
});

describeUserProfileStoreContract('DynamoUserProfileStore (aws-sdk-client-mock)', () => {
  fakeUserTable();
  return { store: new DynamoUserProfileStore({ client, tableName: TABLE }) };
});

describe(`${DYNAMO_ONLY} DynamoUserProfileStore 명령`, () => {
  const store = new DynamoUserProfileStore({ client, tableName: TABLE });
  const Key = { user_id: 'cognito-sub-a', sort_key: 'USER_INFO_ITEM' };
  const registerItem = {
    ...Key,
    email: 'new@example.com',
    nickname: null,
    is_active: true,
    created_at: '2026-12-01T09:00:00.000Z',
    updated_at: '2026-12-01T09:00:00.000Z',
    deleted_at: null,
    language: 'ko',
    distance_unit: 'km',
    is_dark_mode_enabled: false,
    allow_location_storage: false,
  };

  test('create는 AS-IS register와 같은 행을 같은 조건으로 Put한다', async () => {
    mock.on(PutCommand).resolves({});

    await store.create({ ...registerItem, password_hash: '저장하지 않음' });

    expect(inputs(PutCommand)).toEqual([
      {
        TableName: TABLE,
        Item: registerItem,
        ConditionExpression: 'attribute_not_exists(user_id)',
      },
    ]);
  });

  test('create는 조건 실패 때만 강한 일관성 읽기로 저장된 프로필을 돌려준다', async () => {
    mock.on(PutCommand).rejects(conditionFailed());
    mock.on(GetCommand).resolves({ Item: { ...registerItem, nickname: '기존' } });

    await expect(store.create(registerItem)).resolves.toMatchObject({ nickname: '기존' });
    expect(inputs(GetCommand)).toEqual([{ TableName: TABLE, Key, ConsistentRead: true }]);
  });

  test('create는 조건 실패가 아닌 오류를 그대로 전파하고 다시 읽지 않는다', async () => {
    const error = Object.assign(new Error('throttled'), {
      name: 'ProvisionedThroughputExceededException',
    });
    mock.on(PutCommand).rejects(error);

    await expect(store.create(registerItem)).rejects.toBe(error);
    expect(inputs(GetCommand)).toEqual([]);
  });

  test('findByEmail은 AS-IS login과 같은 EmailIndex Query를 보낸다', async () => {
    mock.on(QueryCommand).resolves({ Items: [registerItem] });

    await expect(store.findByEmail('new@example.com')).resolves.toStrictEqual({
      id: 'cognito-sub-a',
      email: 'new@example.com',
      nickname: null,
    });
    expect(inputs(QueryCommand)).toEqual([
      {
        TableName: TABLE,
        IndexName: 'EmailIndex',
        KeyConditionExpression: 'email = :email',
        ExpressionAttributeValues: { ':email': 'new@example.com' },
      },
    ]);
  });

  test('findByEmail은 Items가 없는 응답도 null로 처리한다', async () => {
    mock.on(QueryCommand).resolves({});

    await expect(store.findByEmail('none@example.com')).resolves.toBeNull();
  });

  test('update는 허용 필드와 updated_at만 존재 조건으로 갱신한다', async () => {
    mock.on(UpdateCommand).resolves({ Attributes: { ...registerItem, language: 'en' } });

    await store.update({
      userId: 'cognito-sub-a',
      changes: { language: 'en', nickname: undefined },
      at: '2026-12-02T00:00:00.000Z',
    });

    expect(inputs(UpdateCommand)).toEqual([
      {
        TableName: TABLE,
        Key,
        UpdateExpression: 'SET #f0 = :v0, #f1 = :v1',
        ExpressionAttributeNames: { '#f0': 'language', '#f1': 'updated_at' },
        ExpressionAttributeValues: { ':v0': 'en', ':v1': '2026-12-02T00:00:00.000Z' },
        ConditionExpression: 'attribute_exists(user_id)',
        ReturnValues: 'ALL_NEW',
      },
    ]);
  });

  test('update는 허용되지 않은 필드가 있으면 DynamoDB를 호출하지 않는다', async () => {
    await expect(
      store.update({ userId: 'cognito-sub-a', changes: { email: 'x@example.com' } }),
    ).rejects.toMatchObject({ name: 'ValidationError' });
    expect(mock.calls()).toHaveLength(0);
  });

  test('deactivate는 AS-IS withdraw와 같은 속성만 존재 조건으로 갱신한다', async () => {
    const at = '2026-12-05T00:00:00.000Z';
    mock
      .on(UpdateCommand)
      .resolves({ Attributes: { ...registerItem, is_active: false, deleted_at: at } });

    await store.deactivate({ userId: 'cognito-sub-a', at });

    expect(inputs(UpdateCommand)).toEqual([
      {
        TableName: TABLE,
        Key,
        UpdateExpression: 'SET is_active = :active, deleted_at = :deletedAt',
        ExpressionAttributeValues: { ':active': false, ':deletedAt': at },
        ConditionExpression: 'attribute_exists(user_id)',
        ReturnValues: 'ALL_NEW',
      },
    ]);
  });

  test.each(['update', 'deactivate'])(
    '%s는 조건 실패가 아닌 오류를 그대로 전파한다',
    async (method) => {
      const error = new Error('network');
      mock.on(UpdateCommand).rejects(error);
      const input = {
        userId: 'cognito-sub-a',
        changes: { nickname: 'x' },
        at: '2026-12-05T00:00:00.000Z',
      };

      await expect(store[method](input)).rejects.toBe(error);
    },
  );
});
