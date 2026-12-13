// DynamoDB 구현에 공통 계약을 돌린다(#44). AWS 대신 aws-sdk-client-mock 하네스를 쓴다.
const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
const { BatchGetCommand, DynamoDBDocumentClient, GetCommand } = require('@aws-sdk/lib-dynamodb');
const { mockClient } = require('aws-sdk-client-mock');
const { describeCourseStoreContract, courseRow } = require('./courseStore.contract');
const { makeDynamoCourseStoreHarness, TABLE_NAME } = require('./dynamo/courseStoreHarness');
const { useHarness } = require('./support/contract');

const mock = mockClient(DynamoDBDocumentClient);
const client = DynamoDBDocumentClient.from(new DynamoDBClient({ region: 'ap-northeast-2' }));
const makeHarness = makeDynamoCourseStoreHarness(mock, client);

afterAll(() => {
  mock.restore();
  client.destroy();
});

describeCourseStoreContract('DynamoCourseStore', makeHarness, 'dynamo');

describe('DynamoCourseStore 요청 모양', () => {
  const setup = useHarness(makeHarness);
  const rows = (count) => Array.from({ length: count }, (_, i) => courseRow(i + 1));

  test('findById는 course_id 키로 GetItem 한 번만 보낸다', async () => {
    const { store, inspect } = await setup({ rows: rows(1) });
    await store.findById('course_001');
    expect(inspect.calls(GetCommand)).toEqual([
      { TableName: TABLE_NAME, Key: { course_id: 'course_001' } },
    ]);
  });

  test('식별할 수 없는 ID는 DynamoDB를 부르지 않는다', async () => {
    const { store, inspect } = await setup({ rows: rows(1) });
    expect(await store.findById('')).toBeNull();
    expect(await store.findByIds([null, '', 3])).toEqual([]);
    expect(inspect.calls(GetCommand)).toHaveLength(0);
    expect(inspect.calls(BatchGetCommand)).toHaveLength(0);
  });

  test('중복을 뺀 250개 ID를 100·100·50개로 나누고 요청 순서대로 반환한다', async () => {
    const all = rows(250);
    const ids = all.map((row) => row.course_id).reverse();
    const { store, inspect } = await setup({ rows: all });

    const courses = await store.findByIds([...ids, ids[0], ids[120]]);

    const sizes = inspect.calls(BatchGetCommand).map((i) => i.RequestItems[TABLE_NAME].Keys.length);
    expect(sizes).toEqual([100, 100, 50]);
    expect(courses.map((course) => course.course_id)).toEqual(ids);
  });

  test('미처리 키만 다시 요청하고, 한도(기본 3회)를 넘기면 거부한다', async () => {
    const retried = await setup({
      rows: rows(5),
      simulate: { unprocessedKeys: { ids: ['course_002'], times: 3 } },
    });
    await retried.store.findByIds(rows(5).map((row) => row.course_id));
    const keys = retried.inspect
      .calls(BatchGetCommand)
      .map((i) => i.RequestItems[TABLE_NAME].Keys.map((key) => key.course_id));
    expect(keys).toEqual([
      ['course_001', 'course_002', 'course_003', 'course_004', 'course_005'],
      ['course_002'],
      ['course_002'],
      ['course_002'],
    ]);

    const exhausted = await setup({
      rows: rows(5),
      simulate: { unprocessedKeys: { ids: ['course_002'], times: 4 } },
    });
    await expect(exhausted.store.findByIds(['course_002'])).rejects.toMatchObject({
      name: 'StoreError',
      message: expect.stringContaining('미처리 키 1개'),
    });
    expect(exhausted.inspect.calls(BatchGetCommand)).toHaveLength(4);
  });

  test('BatchGet 실패는 그대로 전파한다', async () => {
    const { store } = await setup({ rows: rows(1) });
    const error = new Error('throttled');
    mock.on(BatchGetCommand).rejects(error);
    await expect(store.findByIds(['course_001'])).rejects.toBe(error);
  });
});
