/**
 * DynamoUserCourseStore에 메모리 구현과 같은 UserCourseStore 계약을 적용한다 (#46, QR1.3).
 * AWS 대신 aws-sdk-client-mock 위의 가짜 테이블이 조건식·갱신식·GSI 질의를 실제로 평가한다.
 * 테이블과 GSI 정의는 sst.config.ts·infra/terraform의 USER_COURSE 테이블과 같다.
 */
const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
const {
  DynamoDBDocumentClient,
  DeleteCommand,
  GetCommand,
  PutCommand,
  QueryCommand,
  UpdateCommand,
} = require('@aws-sdk/lib-dynamodb');
const { DynamoUserCourseStore } = require('data-access/adapters/dynamo/DynamoUserCourseStore');
const { describeUserCourseStoreContract } = require('./userCourseStore.contract');
const { createFakeTable } = require('./support/fakeDynamoTable');

const TABLE = 'ku-swt-test-USER_COURSE_TABLE';
const USER_COURSE_TABLE = {
  tableName: TABLE,
  primaryIndex: { hashKey: 'user_id', rangeKey: 'sort_key' },
  globalIndexes: {
    usercourse_saved_at_index: { hashKey: 'user_id', rangeKey: 'saved_at' },
    usercourse_updated_at_index: { hashKey: 'user_id', rangeKey: 'updated_at' },
  },
};

const at = (minute) => new Date(Date.UTC(2026, 11, 1, 9, minute)).toISOString();

const makeHarness = (options = {}) => {
  const client = DynamoDBDocumentClient.from(new DynamoDBClient({ region: 'ap-northeast-2' }));
  const table = createFakeTable({ client, ...USER_COURSE_TABLE, ...options });
  return {
    store: new DynamoUserCourseStore({ client, tableName: TABLE }),
    table,
    settleIndexes: table.settleIndexes,
    cleanup: () => {
      table.restore();
      client.destroy();
    },
  };
};

describeUserCourseStoreContract('DynamoUserCourseStore (SDK mock)', makeHarness, 'dynamo');

// 1MB 페이지 한도로 Query가 여러 번 끊겨도 같은 계약을 지킨다.
describeUserCourseStoreContract(
  'DynamoUserCourseStore (SDK mock, 페이지 1건)',
  () => makeHarness({ pageSize: 1 }),
  'dynamo',
);

describe('DynamoUserCourseStore 저장 형식과 조건식', () => {
  let harness;
  beforeEach(() => {
    harness = makeHarness();
  });
  afterEach(() => harness.cleanup());
  const inputs = (command) =>
    harness.table.mock.commandCalls(command).map((call) => call.args[0].input);

  test('기존 서비스와 같은 키와 속성으로 저장한다', async () => {
    const { store, table } = harness;
    await store.save({ userId: 'u', courseId: 'c1', savedAt: at(0) });
    await store.recordRecent({ userId: 'u', courseId: 'c1', viewedAt: at(1) });

    expect(table.items()).toEqual([
      { user_id: 'u', sort_key: 'SAVED#c1', course_id: 'c1', saved_at: at(0) },
      { user_id: 'u', sort_key: 'RECENT#c1', course_id: 'c1', viewed_at: at(1), updated_at: at(1) },
    ]);
  });

  test('쓰기는 읽기 없이 조건부 명령 한 번으로 끝난다', async () => {
    const { store } = harness;
    await store.save({ userId: 'u', courseId: 'c1', savedAt: at(0) });
    await store.recordRecent({ userId: 'u', courseId: 'c1', viewedAt: at(1) });
    await store.remove({ userId: 'u', courseId: 'c1' });
    await store.removeRecent({ userId: 'u', courseId: 'c1' });

    expect(inputs(PutCommand)).toEqual([
      expect.objectContaining({ ConditionExpression: 'attribute_not_exists(sort_key)' }),
    ]);
    expect(inputs(UpdateCommand)).toEqual([
      expect.objectContaining({
        ConditionExpression:
          'attribute_not_exists(sort_key) OR attribute_not_exists(updated_at) OR updated_at < :at',
        ReturnValues: 'ALL_OLD',
      }),
    ]);
    expect(inputs(DeleteCommand).map((input) => input.ConditionExpression)).toEqual([
      'attribute_exists(sort_key)',
      'attribute_exists(sort_key)',
    ]);
    expect(inputs(QueryCommand)).toEqual([]);
    expect(inputs(GetCommand)).toEqual([]);
  });

  test('recordRecent 결과 시각은 ALL_OLD 응답으로 정하고, 조건 실패일 때만 강한 일관성 단건 조회로 복원한다 (#49)', async () => {
    const { store } = harness;
    await store.recordRecent({ userId: 'u', courseId: 'c1', viewedAt: at(1) });
    await expect(
      store.recordRecent({ userId: 'u', courseId: 'c1', viewedAt: at(5) }),
    ).resolves.toEqual({ created: false, viewed_at: at(1), updated_at: at(5) });
    expect(inputs(GetCommand)).toEqual([]);

    await expect(
      store.recordRecent({ userId: 'u', courseId: 'c1', viewedAt: at(3) }),
    ).resolves.toEqual({ created: false, viewed_at: at(1), updated_at: at(5) });
    expect(inputs(GetCommand)).toEqual([
      { TableName: TABLE, Key: { user_id: 'u', sort_key: 'RECENT#c1' }, ConsistentRead: true },
    ]);
    // 목록 인덱스로 추측하지 않는다.
    expect(inputs(QueryCommand)).toEqual([]);
  });

  test('recordRecent 조건 실패 뒤 행이 지워졌으면 다시 기록하고, 계속 확정하지 못하면 오류다 (#49)', async () => {
    const { store, table } = harness;
    const conditionFailed = Object.assign(new Error('The conditional request failed'), {
      name: 'ConditionalCheckFailedException',
    });
    table.mock.on(UpdateCommand).rejectsOnce(conditionFailed).resolves({});
    table.mock.on(GetCommand).resolves({});
    await expect(
      store.recordRecent({ userId: 'u', courseId: 'c9', viewedAt: at(2) }),
    ).resolves.toEqual({ created: true, viewed_at: at(2), updated_at: at(2) });

    table.mock.on(UpdateCommand).rejects(conditionFailed);
    await expect(
      store.recordRecent({ userId: 'u', courseId: 'c9', viewedAt: at(2) }),
    ).rejects.toMatchObject({ name: 'StoreError' });
  });

  test('recordRecent(returnRecord:false)는 조건부 Update 한 번뿐이고 조건 실패여도 GetCommand를 부르지 않는다 (#55)', async () => {
    const { store, table } = harness;
    await expect(
      store.recordRecent({ userId: 'u', courseId: 'c1', viewedAt: at(1), returnRecord: false }),
    ).resolves.toEqual({ created: true, updated: true });
    await expect(
      store.recordRecent({ userId: 'u', courseId: 'c1', viewedAt: at(5), returnRecord: false }),
    ).resolves.toEqual({ created: false, updated: true });
    // 같은 시각과 이른 시각은 조건 실패다.
    for (const minute of [5, 3]) {
      await expect(
        store.recordRecent({
          userId: 'u',
          courseId: 'c1',
          viewedAt: at(minute),
          returnRecord: false,
        }),
      ).resolves.toEqual({ created: false, updated: false });
    }

    expect(inputs(UpdateCommand)).toHaveLength(4);
    for (const input of inputs(UpdateCommand))
      expect(input).toEqual(
        expect.objectContaining({
          Key: { user_id: 'u', sort_key: 'RECENT#c1' },
          ConditionExpression:
            'attribute_not_exists(sort_key) OR attribute_not_exists(updated_at) OR updated_at < :at',
        }),
      );
    expect(inputs(GetCommand)).toEqual([]);
    expect(inputs(QueryCommand)).toEqual([]);
    expect(table.items()).toEqual([
      { user_id: 'u', sort_key: 'RECENT#c1', course_id: 'c1', viewed_at: at(1), updated_at: at(5) },
    ]);
  });

  test('recordRecent(returnRecord:false)는 조건 실패를 재시도하지 않고, 다른 오류는 그대로 전파한다 (#55)', async () => {
    const { store, table } = harness;
    const conditionFailed = Object.assign(new Error('The conditional request failed'), {
      name: 'ConditionalCheckFailedException',
    });
    table.mock.on(UpdateCommand).rejects(conditionFailed);
    await expect(
      store.recordRecent({ userId: 'u', courseId: 'c1', viewedAt: at(2), returnRecord: false }),
    ).resolves.toEqual({ created: false, updated: false });
    expect(inputs(UpdateCommand)).toHaveLength(1);
    expect(inputs(GetCommand)).toEqual([]);

    const error = Object.assign(new Error('처리량 초과'), {
      name: 'ProvisionedThroughputExceededException',
    });
    table.mock.on(UpdateCommand).rejects(error);
    await expect(
      store.recordRecent({ userId: 'u', courseId: 'c1', viewedAt: at(3), returnRecord: false }),
    ).rejects.toBe(error);
    expect(inputs(GetCommand)).toEqual([]);
  });

  test('목록은 GSI를 최신순으로 읽고 다른 종류의 행은 거른다', async () => {
    const { store, table } = harness;
    // 레거시 데이터에 updated_at이 붙은 SAVED 행이 있어도 최근 목록에 섞이지 않는다.
    table.put({
      user_id: 'u',
      sort_key: 'SAVED#legacy',
      course_id: 'legacy',
      saved_at: at(0),
      updated_at: at(50),
    });
    await store.recordRecent({ userId: 'u', courseId: 'c1', viewedAt: at(1) });

    const { items } = await store.listRecent({ userId: 'u' });

    expect(items).toEqual([{ course_id: 'c1', viewed_at: at(1), updated_at: at(1) }]);
    expect(inputs(QueryCommand)[0]).toEqual({
      TableName: TABLE,
      IndexName: 'usercourse_updated_at_index',
      KeyConditionExpression: 'user_id = :uid',
      FilterExpression: 'begins_with(sort_key, :prefix)',
      ExpressionAttributeValues: { ':uid': 'u', ':prefix': 'RECENT#' },
      ScanIndexForward: false,
    });
  });

  test('limit이 있으면 한 건만 더 읽어 다음 페이지 유무를 정한다', async () => {
    const { store } = harness;
    for (let i = 1; i <= 3; i += 1) {
      await store.save({ userId: 'u', courseId: `c${i}`, savedAt: at(i) });
    }

    const first = await store.listSaved({ userId: 'u', limit: 2 });

    expect(inputs(QueryCommand).map((input) => input.Limit)).toEqual([3]);
    expect(first.items.map((item) => item.course_id)).toEqual(['c3', 'c2']);
    expect(typeof first.nextCursor).toBe('string');
    const second = await store.listSaved({ userId: 'u', limit: 2, cursor: first.nextCursor });
    expect(inputs(QueryCommand)[1].ExclusiveStartKey).toEqual({
      user_id: 'u',
      sort_key: 'SAVED#c2',
      saved_at: at(2),
    });
    expect(second).toEqual({ items: [{ course_id: 'c1', saved_at: at(1) }] });
  });

  test('커서는 요청한 사용자의 키로만 복원한다', async () => {
    const { store } = harness;
    for (let i = 1; i <= 3; i += 1) {
      await store.save({ userId: 'u', courseId: `c${i}`, savedAt: at(i) });
    }
    const { nextCursor } = await store.listSaved({ userId: 'u', limit: 1 });

    await store.listSaved({ userId: 'other', limit: 1, cursor: nextCursor });

    expect(inputs(QueryCommand)[1].ExclusiveStartKey.user_id).toBe('other');
  });

  test('조건 실패가 아닌 오류는 결과로 바꾸지 않고 그대로 전파한다', async () => {
    const { store, table } = harness;
    const error = Object.assign(new Error('처리량 초과'), {
      name: 'ProvisionedThroughputExceededException',
    });
    table.mock.on(PutCommand).rejects(error);
    table.mock.on(UpdateCommand).rejects(error);
    table.mock.on(DeleteCommand).rejects(error);

    await expect(store.save({ userId: 'u', courseId: 'c', savedAt: at(0) })).rejects.toBe(error);
    await expect(store.recordRecent({ userId: 'u', courseId: 'c', viewedAt: at(0) })).rejects.toBe(
      error,
    );
    await expect(store.remove({ userId: 'u', courseId: 'c' })).rejects.toBe(error);
    await expect(store.removeRecent({ userId: 'u', courseId: 'c' })).rejects.toBe(error);
  });

  test('목록 다음 페이지 조회가 실패하면 부분 목록을 반환하지 않는다', async () => {
    const { store, table } = harness;
    const error = new Error('다음 페이지 실패');
    table.mock
      .on(QueryCommand)
      .resolvesOnce({
        Items: [],
        LastEvaluatedKey: { user_id: 'u', sort_key: 'SAVED#a', saved_at: at(0) },
      })
      .rejects(error);

    await expect(store.listSaved({ userId: 'u' })).rejects.toBe(error);
  });
});

describe('DynamoUserCourseStore GSI 최종 일관성', () => {
  test('인덱스 반영 전에는 이전 순서가 보일 수 있고, 반영 뒤에는 최신순이다', async () => {
    const harness = makeHarness({ lagIndexes: true });
    try {
      const { store, settleIndexes } = harness;
      await store.recordRecent({ userId: 'u', courseId: 'c1', viewedAt: at(1) });
      await store.recordRecent({ userId: 'u', courseId: 'c2', viewedAt: at(2) });
      await settleIndexes();
      await store.recordRecent({ userId: 'u', courseId: 'c1', viewedAt: at(3) });

      const stale = await store.listRecent({ userId: 'u' });
      expect(stale.items.map((item) => item.course_id)).toEqual(['c2', 'c1']);
      // 기본 테이블 기준 개수는 바로 정확하다.
      expect(await store.getCounts({ userId: 'u' })).toEqual({
        saved_courses_count: 0,
        recent_courses_count: 2,
      });

      await settleIndexes();
      const settled = await store.listRecent({ userId: 'u' });
      expect(settled.items).toEqual([
        { course_id: 'c1', viewed_at: at(1), updated_at: at(3) },
        { course_id: 'c2', viewed_at: at(2), updated_at: at(2) },
      ]);
    } finally {
      harness.cleanup();
    }
  });
});

describe('DynamoUserCourseStore.removeAllForUser 명령과 재시도 (#59 · D12)', () => {
  const { BatchWriteCommand } = require('@aws-sdk/lib-dynamodb');
  let harness;
  let sleeps;
  const storeWith = (options = {}) =>
    new DynamoUserCourseStore({
      client: harness.client,
      tableName: TABLE,
      sleep: async (ms) => sleeps.push(ms),
      ...options,
    });
  beforeEach(() => {
    const client = DynamoDBDocumentClient.from(new DynamoDBClient({ region: 'ap-northeast-2' }));
    const table = createFakeTable({ client, ...USER_COURSE_TABLE });
    harness = {
      client,
      table,
      cleanup: () => {
        table.restore();
        client.destroy();
      },
    };
    sleeps = [];
  });
  afterEach(() => harness.cleanup());
  const inputs = (command) =>
    harness.table.mock.commandCalls(command).map((call) => call.args[0].input);
  const seed = (userId, sortKeys) => {
    for (const sort_key of sortKeys) harness.table.put({ user_id: userId, sort_key });
  };
  const sortKeysOf = (userId) =>
    harness.table
      .items()
      .filter((item) => item.user_id === userId)
      .map((item) => item.sort_key)
      .sort();

  test('사용자 파티션 전체(SAVED#·RECENT#·WALK#·STATS)를 강한 일관성 키 Query와 25개 이하 배치로 지운다', async () => {
    const keys = [
      ...Array.from({ length: 20 }, (_, i) => `SAVED#c${i}`),
      ...Array.from({ length: 10 }, (_, i) => `RECENT#c${i}`),
      'WALK#req-1',
      'STATS',
    ];
    seed('u', keys);
    seed('other', ['SAVED#c1', 'STATS']);

    await expect(storeWith().removeAllForUser({ userId: 'u' })).resolves.toEqual({
      removed: keys.length,
    });

    expect(sortKeysOf('u')).toEqual([]);
    expect(sortKeysOf('other')).toEqual(['SAVED#c1', 'STATS']);
    expect(inputs(QueryCommand)).toEqual([
      {
        TableName: TABLE,
        KeyConditionExpression: 'user_id = :uid',
        ExpressionAttributeValues: { ':uid': 'u' },
        ProjectionExpression: 'user_id, sort_key',
        ConsistentRead: true,
      },
    ]);
    const batches = inputs(BatchWriteCommand).map((input) => input.RequestItems[TABLE]);
    expect(batches.map((batch) => batch.length)).toEqual([25, 7]);
    expect(batches.flat().every((request) => Object.keys(request).join() === 'DeleteRequest')).toBe(
      true,
    );
    expect(sleeps).toEqual([]);
  });

  test('UnprocessedItems는 백오프 뒤 그 항목만 다시 보낸다', async () => {
    seed('u', ['SAVED#a', 'SAVED#b', 'SAVED#c', 'STATS']);
    harness.table.leaveUnprocessed(2);
    harness.table.leaveUnprocessed(1);

    await expect(storeWith().removeAllForUser({ userId: 'u' })).resolves.toEqual({ removed: 4 });

    expect(sortKeysOf('u')).toEqual([]);
    expect(inputs(BatchWriteCommand).map((input) => input.RequestItems[TABLE].length)).toEqual([
      4, 2, 1,
    ]);
    expect(sleeps).toEqual([50, 100]);
  });

  test('끝내 남으면 StoreError를 던지고, 다시 부르면 남은 행부터 지운다 (QR2.2)', async () => {
    seed('u', ['SAVED#a', 'SAVED#b', 'STATS']);
    for (let i = 0; i < 3; i += 1) harness.table.leaveUnprocessed(1);
    const store = storeWith({ batchAttempts: 3 });

    await expect(store.removeAllForUser({ userId: 'u' })).rejects.toMatchObject({
      name: 'StoreError',
    });
    expect(sortKeysOf('u')).toHaveLength(1);

    await expect(store.removeAllForUser({ userId: 'u' })).resolves.toEqual({ removed: 1 });
    expect(sortKeysOf('u')).toEqual([]);
  });

  test('BatchWriteItem 오류는 그대로 전파한다', async () => {
    seed('u', ['SAVED#a']);
    const error = new Error('throttled');
    harness.table.mock.on(BatchWriteCommand).rejects(error);
    await expect(storeWith().removeAllForUser({ userId: 'u' })).rejects.toBe(error);
  });
});
