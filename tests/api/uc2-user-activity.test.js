/**
 * #40 응답 스냅샷: UC2 관심·최근·걷기 기록 (UserActivity 도메인 Lambda, 9개 Route. #52 이전 User Lambda).
 * describe 이름은 sst.config.ts의 routeKey와 같아야 한다(route-coverage.test.js가 확인).
 */
const { USER_ID, awsError, invoke, useFixedClock } = require('../helpers/api-harness');

const { mockClient } = require('aws-sdk-client-mock');
const {
  DynamoDBDocumentClient,
  GetCommand,
  QueryCommand,
  PutCommand,
  UpdateCommand,
  DeleteCommand,
  BatchGetCommand,
  TransactWriteCommand,
} = require('@aws-sdk/lib-dynamodb');

const { handler } = require('../../services/user-activity/handler');
const { TABLES, GSI } = require('../../src/config/dynamodb');
const {
  COURSE_ID,
  courseItem,
  courseList,
  activityItem,
  savedLinks,
  recentLinks,
  fakeExternalApis,
} = require('../fixtures/api');

jest.mock('axios', () => ({ get: jest.fn() }));
const axios = require('axios');

const ddbMock = mockClient(DynamoDBDocumentClient);

useFixedClock();

const courseKey = (courseId) => ({ TableName: TABLES.COURSE_DATA, Key: { course_id: courseId } });
const userCourseKey = (sortKey) => ({
  TableName: TABLES.USER_COURSE,
  Key: { user_id: USER_ID, sort_key: sortKey },
});
const conditionalCheckFailed = () =>
  awsError('ConditionalCheckFailedException', 'The conditional request failed');

beforeEach(() => {
  ddbMock.reset();
  axios.get.mockReset().mockImplementation(fakeExternalApis());

  // 일반 규칙을 먼저, 특정 입력 규칙을 나중에 등록한다.
  ddbMock.onAnyCommand().rejects(new Error('테스트에 등록하지 않은 DynamoDB 호출'));
  ddbMock.on(GetCommand).resolves({});
  ddbMock.on(GetCommand, courseKey(COURSE_ID)).callsFake(() => ({ Item: courseItem() }));
  ddbMock.on(BatchGetCommand).callsFake(() => ({
    Responses: { [TABLES.COURSE_DATA]: courseList() },
  }));
});

describe('GET /user/courses/saved-courses', () => {
  const route = 'GET /user/courses/saved-courses';

  test('200 정상: 저장한 코스 목록', async () => {
    ddbMock
      .on(QueryCommand, { TableName: TABLES.USER_COURSE, IndexName: GSI.SAVED_COURSE })
      .resolves({ Items: savedLinks(USER_ID) });
    expect(await invoke(handler, route)).toMatchSnapshot();
  });

  test('200 정상: 저장한 코스 없음', async () => {
    ddbMock
      .on(QueryCommand, { TableName: TABLES.USER_COURSE, IndexName: GSI.SAVED_COURSE })
      .resolves({ Items: [] });
    expect(await invoke(handler, route)).toMatchSnapshot();
  });
});

describe('PUT /user/courses/saved-courses/{courseId}', () => {
  const route = 'PUT /user/courses/saved-courses/{courseId}';

  test('201 정상: 새로 저장', async () => {
    ddbMock.on(PutCommand, { TableName: TABLES.USER_COURSE }).resolves({});
    expect(
      await invoke(handler, route, { pathParameters: { courseId: COURSE_ID } }),
    ).toMatchSnapshot();
  });

  test('200 정상: 이미 저장됨', async () => {
    ddbMock.on(PutCommand, { TableName: TABLES.USER_COURSE }).rejects(conditionalCheckFailed());
    expect(
      await invoke(handler, route, { pathParameters: { courseId: COURSE_ID } }),
    ).toMatchSnapshot();
  });

  test('404 없는 코스', async () => {
    expect(
      await invoke(handler, route, { pathParameters: { courseId: 'no_such_course' } }),
    ).toMatchSnapshot();
  });
});

describe('DELETE /user/courses/saved-courses/{courseId}', () => {
  const route = 'DELETE /user/courses/saved-courses/{courseId}';

  test('200 정상', async () => {
    ddbMock.on(DeleteCommand, userCourseKey(`SAVED#${COURSE_ID}`)).resolves({});
    expect(
      await invoke(handler, route, { pathParameters: { courseId: COURSE_ID } }),
    ).toMatchSnapshot();
  });

  test('404 저장하지 않은 코스', async () => {
    ddbMock.on(DeleteCommand).rejects(conditionalCheckFailed());
    expect(
      await invoke(handler, route, { pathParameters: { courseId: 'no_such_course' } }),
    ).toMatchSnapshot();
  });
});

describe('GET /user/courses/recent-courses', () => {
  const route = 'GET /user/courses/recent-courses';

  test('200 정상: 최근 본 코스 목록', async () => {
    ddbMock
      .on(QueryCommand, { TableName: TABLES.USER_COURSE, IndexName: GSI.RECENT_COURSE })
      .resolves({ Items: recentLinks(USER_ID) });
    expect(await invoke(handler, route)).toMatchSnapshot();
  });
});

describe('PUT /user/courses/recent-courses/{courseId}', () => {
  const route = 'PUT /user/courses/recent-courses/{courseId}';

  // #49: 최근 기록은 조건부 UpdateItem(ReturnValues ALL_OLD) 한 번으로 쓴다. 이전 행이 없으면 Attributes가 없다.
  test('201 정상: 새로 추가', async () => {
    ddbMock.on(UpdateCommand, userCourseKey(`RECENT#${COURSE_ID}`)).resolves({});
    expect(
      await invoke(handler, route, { pathParameters: { courseId: COURSE_ID } }),
    ).toMatchSnapshot();
  });

  test('200 정상: 이미 있으면 updated_at 갱신', async () => {
    const [existing] = recentLinks(USER_ID);
    // ALL_OLD는 갱신 전 행을 돌려준다. 응답의 viewed_at은 이 이전 행에서, updated_at은 이번 시각에서 온다.
    ddbMock.on(UpdateCommand, userCourseKey(`RECENT#${COURSE_ID}`)).resolves({ Attributes: existing });
    expect(
      await invoke(handler, route, { pathParameters: { courseId: COURSE_ID } }),
    ).toMatchSnapshot();
  });

  test('404 없는 코스', async () => {
    expect(
      await invoke(handler, route, { pathParameters: { courseId: 'no_such_course' } }),
    ).toMatchSnapshot();
  });
});

describe('DELETE /user/courses/recent-courses/{courseId}', () => {
  const route = 'DELETE /user/courses/recent-courses/{courseId}';

  test('200 정상', async () => {
    ddbMock.on(DeleteCommand, userCourseKey(`RECENT#${COURSE_ID}`)).resolves({});
    expect(
      await invoke(handler, route, { pathParameters: { courseId: COURSE_ID } }),
    ).toMatchSnapshot();
  });

  test('404 목록에 없는 코스', async () => {
    ddbMock.on(DeleteCommand).rejects(conditionalCheckFailed());
    expect(
      await invoke(handler, route, { pathParameters: { courseId: 'no_such_course' } }),
    ).toMatchSnapshot();
  });
});

describe('POST /user/stats/walk', () => {
  const route = 'POST /user/stats/walk';

  // #57: 지금 앱은 Idempotency-Key를 보내지 않는다(CON-2). 본문은 그대로이고 경고 헤더만 붙는다(P3 8절).
  test('200 정상', async () => {
    ddbMock
      .on(GetCommand, { TableName: TABLES.USER_COURSE, Key: { user_id: USER_ID, sort_key: 'STATS' } })
      .resolves({
        Item: { user_id: USER_ID, sort_key: 'STATS', total_walk_distance_km: 12.5, version: 1 },
      });
    ddbMock.on(TransactWriteCommand).resolves({});
    expect(await invoke(handler, route, { body: { distance_km: 3.2 } })).toMatchSnapshot();
  });

  test('200 정상: Idempotency-Key 있음(경고 헤더 없음)', async () => {
    ddbMock
      .on(GetCommand, { TableName: TABLES.USER_COURSE, Key: { user_id: USER_ID, sort_key: 'STATS' } })
      .resolves({
        Item: { user_id: USER_ID, sort_key: 'STATS', total_walk_distance_km: 12.5, version: 1 },
      });
    ddbMock.on(TransactWriteCommand).resolves({});
    expect(
      await invoke(handler, route, {
        body: { distance_km: 3.2 },
        headers: { 'idempotency-key': '7b0e5f6a-8f1c-4c55-9d1e-3a2b1c0d9e8f' },
      }),
    ).toMatchSnapshot();
  });

  // 현재 동작 기록: zod 4에서 ZodError.errors가 없어 validateBody가 TypeError를 던지고 500이 된다.
  test('400 의도, 현재 500: 걷기 거리가 음수', async () => {
    expect(await invoke(handler, route, { body: { distance_km: -1 } })).toMatchSnapshot();
  });
});

describe('GET /user/stats', () => {
  const route = 'GET /user/stats';

  test('200 정상: 기록 있음', async () => {
    ddbMock
      .on(GetCommand, {
        TableName: TABLES.USER,
        Key: { user_id: USER_ID, sort_key: 'USER_ACTIVITY_ITEM' },
      })
      .resolves({ Item: activityItem(USER_ID) });
    expect(await invoke(handler, route)).toMatchSnapshot();
  });

  test('200 정상: 기록 없음(기본값)', async () => {
    expect(await invoke(handler, route)).toMatchSnapshot();
  });
});

describe('PUT /user/coordinates', () => {
  const route = 'PUT /user/coordinates';

  test('200 정상', async () => {
    ddbMock.on(UpdateCommand, { TableName: TABLES.USER }).resolves({});
    expect(
      await invoke(handler, route, { body: { latitude: 37.5407, longitude: 127.0793 } }),
    ).toMatchSnapshot();
  });

  // 현재 동작 기록: POST /user/stats/walk와 같은 이유로 500이 된다.
  test('400 의도, 현재 500: 위도 범위 밖', async () => {
    expect(
      await invoke(handler, route, { body: { latitude: 120, longitude: 127.0793 } }),
    ).toMatchSnapshot();
  });
});
