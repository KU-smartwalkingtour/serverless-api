/**
 * #37 (F1): 코스 상세·좌표 조회가 COURSE_DATA에 쓰지 않는지 확인한다.
 *
 * - AS-IS(7aed617)의 logCourseView는 로그인 사용자가 상세·좌표를 조회하면
 *   COURSE_DATA에 PutItem을 보내 같은 course_id 항목을 덮어썼다.
 * - 이 테스트는 핸들러를 그대로 호출하고 AWS SDK만 aws-sdk-client-mock으로 바꿔 끼운다.
 *   실제 AWS 자원에는 접근하지 않는다.
 * - 응답 스냅샷은 7aed617 코드에서 먼저 만든 것이다. 응답이 바뀌면 실패해야 한다(CON-2).
 */
const { Readable } = require('stream');
const { mockClient } = require('aws-sdk-client-mock');
const {
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  UpdateCommand,
  DeleteCommand,
  BatchWriteCommand,
  TransactWriteCommand,
} = require('@aws-sdk/lib-dynamodb');
const { S3Client, GetObjectCommand } = require('@aws-sdk/client-s3');

const { handler } = require('../../../services/course-catalog/handler');
const { TABLES } = require('../../../src/config/dynamodb');
const { COURSE_ID, courseItem, gpxXml } = require('../../fixtures/courses');

const ddbMock = mockClient(DynamoDBDocumentClient);
const s3Mock = mockClient(S3Client);

const WRITE_COMMANDS = [
  PutCommand,
  UpdateCommand,
  DeleteCommand,
  BatchWriteCommand,
  TransactWriteCommand,
];

const USER_ID = 'test-user-sub';

const buildEvent = (routeKey, courseId, userId) => ({
  routeKey,
  pathParameters: { courseId },
  queryStringParameters: null,
  requestContext: userId ? { authorizer: { jwt: { claims: { sub: userId } } } } : {},
});

const detailRoute = 'GET /courses/{courseId}';
const coordinatesRoute = 'GET /courses/{courseId}/coordinates';

// 핸들러가 반환된 뒤에 남아 있는 비동기 작업(AS-IS의 logCourseView(...).catch())이 실행될 기회를 준다.
const flushPendingWork = () => new Promise((resolve) => setImmediate(resolve));

// 실패 메시지에 명령 이름과 입력만 보이도록 줄인다.
const summarize = (call) => ({
  command: call.args[0].constructor.name,
  input: call.args[0].input,
});

const writeCalls = () =>
  WRITE_COMMANDS.flatMap((Command) => ddbMock.commandCalls(Command)).map(summarize);

const ddbCalls = () => ddbMock.calls().map(summarize);

const parse = (res) => ({ ...res, body: JSON.parse(res.body) });

beforeEach(() => {
  ddbMock.reset();
  s3Mock.reset();

  // 일반 규칙을 먼저, 특정 입력 규칙을 나중에 등록한다.
  ddbMock.on(GetCommand).resolves({});
  ddbMock
    .on(GetCommand, { TableName: TABLES.COURSE_DATA, Key: { course_id: COURSE_ID } })
    .callsFake(() => ({ Item: courseItem() })); // 서비스가 항목을 고치므로 매번 새 객체
  // 쓰기가 오더라도 성공한 것처럼 응답해, 호출 여부만으로 판단한다.
  WRITE_COMMANDS.forEach((Command) => ddbMock.on(Command).resolves({}));

  s3Mock.on(GetObjectCommand).rejects(
    Object.assign(new Error('The specified key does not exist.'), {
      name: 'NoSuchKey',
    }),
  );
  s3Mock
    .on(GetObjectCommand, { Key: `gpx_files/${COURSE_ID}.gpx` })
    .callsFake(() => ({ Body: Readable.from([Buffer.from(gpxXml)]) }));
});

describe('GET /courses/{courseId} (코스 상세)', () => {
  test.each([
    ['로그인 사용자', USER_ID],
    ['비로그인 사용자', null],
  ])('%s: COURSE_DATA에 쓰지 않고 읽기 1건만 보낸다', async (_label, userId) => {
    const res = await handler(buildEvent(detailRoute, COURSE_ID, userId));
    await flushPendingWork();

    expect(res.statusCode).toBe(200);
    expect(writeCalls()).toEqual([]);
    expect(ddbCalls()).toHaveLength(1);
    expect(ddbMock.commandCalls(GetCommand)[0].args[0].input).toEqual({
      TableName: TABLES.COURSE_DATA,
      Key: { course_id: COURSE_ID },
    });
  });

  test('응답 형식이 7aed617과 같다 (CON-2)', async () => {
    const res = await handler(buildEvent(detailRoute, COURSE_ID, USER_ID));
    expect(parse(res)).toMatchSnapshot();
  });

  test('로그인 여부와 관계없이 응답이 같다', async () => {
    const withUser = await handler(buildEvent(detailRoute, COURSE_ID, USER_ID));
    const anonymous = await handler(buildEvent(detailRoute, COURSE_ID, null));
    expect(withUser).toEqual(anonymous);
  });

  test('없는 코스는 기존처럼 404 COURSE_NOT_FOUND이고 쓰기가 없다', async () => {
    const res = await handler(buildEvent(detailRoute, 'no_such_course', USER_ID));
    await flushPendingWork();

    expect(writeCalls()).toEqual([]);
    expect(parse(res)).toMatchSnapshot({
      body: { timestamp: expect.any(String) },
    });
  });
});

describe('GET /courses/{courseId}/coordinates (코스 좌표)', () => {
  test.each([
    ['로그인 사용자', USER_ID],
    ['비로그인 사용자', null],
  ])('%s: DynamoDB를 호출하지 않는다', async (_label, userId) => {
    const res = await handler(buildEvent(coordinatesRoute, COURSE_ID, userId));
    await flushPendingWork();

    expect(res.statusCode).toBe(200);
    expect(ddbCalls()).toEqual([]);
    expect(s3Mock.commandCalls(GetObjectCommand)).toHaveLength(1);
  });

  test('응답 형식이 7aed617과 같다 (CON-2)', async () => {
    const res = await handler(buildEvent(coordinatesRoute, COURSE_ID, USER_ID));
    expect(parse(res)).toMatchSnapshot();
  });

  test('GPX가 없는 코스는 기존처럼 404 COURSE_NOT_FOUND이고 쓰기가 없다', async () => {
    const res = await handler(buildEvent(coordinatesRoute, 'no_such_course', USER_ID));
    await flushPendingWork();

    expect(ddbCalls()).toEqual([]);
    expect(parse(res)).toMatchSnapshot({
      body: { timestamp: expect.any(String) },
    });
  });
});
