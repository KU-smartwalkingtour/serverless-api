/** PORT_CONTRACTS.md 1절 · #115. 같은 원본에서 기존 서비스와 포트의 조회 결과를 대조한다. */
const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
const {
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
  ScanCommand,
} = require('@aws-sdk/lib-dynamodb');
const { mockClient } = require('aws-sdk-client-mock');
const { DynamoCourseStore } = require('data-access/adapters/dynamo/DynamoCourseStore');
const { DynamoSafetyCache } = require('data-access/adapters/dynamo/DynamoSafetyCache');
const { DynamoUserCourseStore } = require('data-access/adapters/dynamo/DynamoUserCourseStore');
const { DynamoUserProfileStore } = require('data-access/adapters/dynamo/DynamoUserProfileStore');
const { DynamoWalkLog } = require('data-access/adapters/dynamo/DynamoWalkLog');
const { InMemoryCourseStore } = require('data-access/adapters/memory/InMemoryCourseStore');
const { courseList } = require('../../fixtures/api');

const mock = mockClient(DynamoDBDocumentClient);
const client = DynamoDBDocumentClient.from(new DynamoDBClient({ region: 'ap-northeast-2' }));
const courses = new DynamoCourseStore({ client, tableName: 'courses-test' });
const counts = new DynamoUserCourseStore({ client, tableName: 'counts-test' });
const profiles = new DynamoUserProfileStore({ client, tableName: 'users-test' });
const walks = new DynamoWalkLog({
  client,
  tableName: 'user-course-test',
  legacyTableName: 'users-test',
});
const userId = 'user-a';
const inputs = (command) => mock.commandCalls(command).map((call) => call.args[0].input);

beforeEach(() => {
  mock.reset();
  mock.onAnyCommand().rejects(new Error('예상하지 않은 명령'));
});
afterAll(() => {
  mock.restore();
  client.destroy();
});

test('search는 빈 페이지를 지나 마지막 코스까지 메모리 구현과 같은 행으로 변환한다', async () => {
  const rows = courseList();
  const first = { course_id: 'first' };
  const second = { course_id: 'second' };
  mock
    .on(ScanCommand)
    .resolvesOnce({ Items: rows.slice(0, 1), LastEvaluatedKey: first })
    .resolvesOnce({ Items: [], LastEvaluatedKey: second })
    .resolves({ Items: [...rows.slice(1), { PK: 'ignore', course_id: 'ignored' }] });
  expect(await courses.search()).toEqual(await new InMemoryCourseStore({ rows }).search());
  const scan = {
    TableName: 'courses-test',
    FilterExpression: 'attribute_exists(course_id) AND attribute_not_exists(PK)',
  };
  expect(inputs(ScanCommand)).toEqual([
    scan,
    { ...scan, ExclusiveStartKey: first },
    { ...scan, ExclusiveStartKey: second },
  ]);
});

test.each([{}, { difficulty: '상' }])(
  'search는 기존 getAllCourses처럼 난이도로만 거른 코스 행을 원래 순서로 반환한다 (%j)',
  async (filter) => {
    // 기존 getAllCourses는 #48에서 searchCourses 유스케이스로 옮겼다. 정렬·제한 없는 결과와 같다.
    mock.on(ScanCommand).resolves({ Items: courseList() });
    const rows = courseList().filter(
      (row) => !filter.difficulty || row.course_difficulty === filter.difficulty,
    );
    expect(rows.length).toBeGreaterThan(0);
    expect(await courses.search(filter)).toEqual(rows);
  },
);

test('search는 첫 페이지가 비어 있어도 다음 Scan의 실패를 전파한다', async () => {
  const cursor = { course_id: 'a' };
  const error = new Error('다음 페이지 조회 실패');
  mock.on(ScanCommand).resolvesOnce({ Items: [], LastEvaluatedKey: cursor }).rejects(error);

  await expect(courses.search()).rejects.toBe(error);
  expect(inputs(ScanCommand)[1].ExclusiveStartKey).toEqual(cursor);
});

test('search는 문자열과 null을 변환하지 않고 키 구조만 제외한다', async () => {
  const rows = [null, '12.5', '?'].map((course_length, i) => ({
    course_id: String(i),
    course_length,
  }));
  mock.on(ScanCommand).resolves({
    Items: [
      ...rows.map((row) => ({ ...row, SK: 'key', sort_key: 'key' })),
      { PK: 'user', course_id: 'ignored' },
      {},
    ],
  });
  expect(await courses.search()).toStrictEqual(rows);
});

test('getCounts는 두 접두사의 페이지 키와 합계를 독립적으로 관리한다', async () => {
  const saved = { user_id: userId, sort_key: 'SAVED#a' };
  const recent = { user_id: userId, sort_key: 'RECENT#b' };
  const query = (prefix) => ({
    TableName: 'counts-test',
    KeyConditionExpression: 'user_id = :uid AND begins_with(sort_key, :sk)',
    ExpressionAttributeValues: { ':uid': userId, ':sk': prefix },
    Select: 'COUNT',
  });
  mock
    .on(QueryCommand, query('SAVED#'))
    .resolvesOnce({ Count: 2, LastEvaluatedKey: saved })
    .resolves({ Count: 3 });
  mock
    .on(QueryCommand, query('RECENT#'))
    .resolvesOnce({ Count: 0, LastEvaluatedKey: recent })
    .resolves({ Count: 4 });
  expect(await counts.getCounts({ userId })).toEqual({
    saved_courses_count: 5,
    recent_courses_count: 4,
  });
  const calls = inputs(QueryCommand);
  expect(calls).toHaveLength(4);
  expect(calls).toEqual(
    expect.arrayContaining([
      query('SAVED#'),
      query('RECENT#'),
      { ...query('SAVED#'), ExclusiveStartKey: saved },
      { ...query('RECENT#'), ExclusiveStartKey: recent },
    ]),
  );
});

test('getCounts는 다음 페이지 실패 시 부분 합계를 반환하지 않는다', async () => {
  mock.on(QueryCommand).resolves({ Count: 0 });
  mock
    .on(QueryCommand, { ExpressionAttributeValues: { ':sk': 'SAVED#' } })
    .resolvesOnce({ Count: 1, LastEvaluatedKey: { user_id: userId, sort_key: 'SAVED#a' } })
    .rejects('조회 실패');
  await expect(counts.getCounts({ userId })).rejects.toThrow('조회 실패');
});

test('프로필이 없으면 null이고 저장·최근 기록이 없으면 각각 0이다', async () => {
  mock.on(GetCommand).resolves({});
  mock.on(QueryCommand).resolves({ Count: 0 });
  expect(await profiles.get(userId)).toBeNull();
  expect(await counts.getCounts({ userId })).toEqual({
    saved_courses_count: 0,
    recent_courses_count: 0,
  });
});

test.each([
  {},
  { language: 'en', distance_unit: 'mi', is_dark_mode_enabled: true, allow_location_storage: true },
])('프로필과 개수를 합치면 기존 getProfile 응답과 같다 (%j)', async (settings) => {
  const Key = { user_id: userId, sort_key: 'USER_INFO_ITEM' };
  const Item = {
    ...Key,
    email: 'a@example.com',
    nickname: '산책',
    is_active: true,
    created_at: '2026-12-01T00:00:00Z',
    ...settings,
  };
  mock.on(GetCommand).resolves({ Item });
  mock.on(QueryCommand).callsFake(({ ExpressionAttributeValues: values }) => ({
    Count: values[':sk'] === 'SAVED#' ? 3 : 7,
  }));
  const profile = await profiles.get(userId);
  expect(inputs(GetCommand)).toEqual([{ TableName: 'users-test', Key }]);
  const courseCounts = await counts.getCounts({ userId });
  // #49에서 기존 userService.getProfile을 지웠으므로 그 응답 규칙(기본값 ko·km·false)을 기대값으로 적는다.
  expect({ ...profile, ...courseCounts }).toEqual({
    email: 'a@example.com',
    nickname: '산책',
    language: settings.language || 'ko',
    distance_unit: settings.distance_unit || 'km',
    is_dark_mode_enabled: settings.is_dark_mode_enabled || false,
    allow_location_storage: settings.allow_location_storage || false,
    saved_courses_count: 3,
    recent_courses_count: 7,
  });
});

test.each([
  undefined,
  { user_id: userId, total_walk_distance_km: 12.5, updated_at: '2026-12-01T09:00:00Z' },
])(
  'STATS가 없으면 옛 활동 항목 유무에 따라 기존 getStats와 같은 거리와 시각을 준다 (%j)',
  async (Item) => {
    mock.on(GetCommand, { TableName: 'user-course-test' }).resolves({});
    mock.on(GetCommand, { TableName: 'users-test' }).resolves({ Item });
    const stats = await walks.getStats(userId);
    expect(inputs(GetCommand)).toEqual([
      {
        TableName: 'user-course-test',
        Key: { user_id: userId, sort_key: 'STATS' },
        ConsistentRead: true,
      },
      {
        TableName: 'users-test',
        Key: { user_id: userId, sort_key: 'USER_ACTIVITY_ITEM' },
        ConsistentRead: true,
      },
    ]);
    // #49에서 지운 기존 userService.getStats와 같은 응답이다.
    expect(stats).toEqual({
      user_id: userId,
      total_walk_distance_km: Item?.total_walk_distance_km ?? 0,
      updated_at: Item?.updated_at ?? null,
    });
  },
);

test('#57 STATS가 있으면 그 누적값과 마지막 걷기 시각을 주고 옛 활동 항목은 읽지 않는다', async () => {
  mock.on(GetCommand, { TableName: 'user-course-test' }).resolves({
    Item: {
      user_id: userId,
      sort_key: 'STATS',
      total_walk_distance_km: 20,
      last_walked_at: '2026-12-02T09:00:00Z',
      version: 3,
    },
  });
  await expect(walks.getStats(userId)).resolves.toEqual({
    user_id: userId,
    total_walk_distance_km: 20,
    updated_at: '2026-12-02T09:00:00Z',
  });
  expect(inputs(GetCommand).map((input) => input.TableName)).toEqual(['user-course-test']);
});

test('SafetyCache는 같은 키로 읽고 쓰며 만료 다음 날을 TTL 초 단위로 저장한다', async () => {
  const tableName = 'cache-test';
  const key = 'forecast';
  const value = { temperature: '12' };
  const expiresAt = '2026-12-01T12:00:00.000Z';
  const cache = new DynamoSafetyCache({ client, tableName, now: () => Date.parse(expiresAt) });
  const item = {
    cache_key: key,
    value,
    expires_at: expiresAt,
    ttl: Date.parse('2026-12-02T12:00:00.000Z') / 1000,
  };
  mock.on(PutCommand).resolves({});
  mock.on(GetCommand).resolves({ Item: item });

  await cache.put({ key, value, expiresAt });
  expect(inputs(PutCommand)).toEqual([{ TableName: tableName, Item: item }]);
  await expect(cache.get(key, { allowStale: true })).resolves.toEqual({
    value,
    expiresAt,
    stale: true,
  });
  expect(inputs(GetCommand)).toEqual([{ TableName: tableName, Key: { cache_key: key } }]);
});
