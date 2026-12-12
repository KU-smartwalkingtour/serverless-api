/**
 * #40 응답 스냅샷: UC1 코스 탐색 (Courses Lambda, 4개 Route).
 * describe 이름은 sst.config.ts의 routeKey와 같아야 한다(route-coverage.test.js가 확인).
 */
const { invoke, useFixedClock } = require('../helpers/api-harness');
const { handler: getHomeCoursesHandler } = require('../../services/course-catalog/handler');

const { Readable } = require('stream');
const { mockClient } = require('aws-sdk-client-mock');
const { DynamoDBDocumentClient, GetCommand, ScanCommand } = require('@aws-sdk/lib-dynamodb');
const { S3Client, GetObjectCommand } = require('@aws-sdk/client-s3');

const { handler } = require('../../src/functions/courses');
const { TABLES } = require('../../src/config/dynamodb');
const { COURSE_ID, courseItem, courseList, gpxXml, fakeExternalApis } = require('../fixtures/api');

jest.mock('axios', () => ({ get: jest.fn() }));
const axios = require('axios');

const ddbMock = mockClient(DynamoDBDocumentClient);
const s3Mock = mockClient(S3Client);

useFixedClock();

beforeEach(() => {
  ddbMock.reset();
  s3Mock.reset();
  axios.get.mockReset().mockImplementation(fakeExternalApis());

  // 일반 규칙을 먼저, 특정 입력 규칙을 나중에 등록한다.
  ddbMock.onAnyCommand().rejects(new Error('테스트에 등록하지 않은 DynamoDB 호출'));
  ddbMock.on(GetCommand, { TableName: TABLES.COURSE_DATA }).resolves({});
  ddbMock
    .on(GetCommand, { TableName: TABLES.COURSE_DATA, Key: { course_id: COURSE_ID } })
    .callsFake(() => ({ Item: courseItem() }));
  ddbMock
    .on(ScanCommand, { TableName: TABLES.COURSE_DATA })
    .callsFake(() => ({ Items: courseList() }));

  s3Mock
    .on(GetObjectCommand)
    .rejects(Object.assign(new Error('The specified key does not exist.'), { name: 'NoSuchKey' }));
  s3Mock
    .on(GetObjectCommand, { Key: `gpx_files/${COURSE_ID}.gpx` })
    .callsFake(() => ({ Body: Readable.from([Buffer.from(gpxXml)]) }));
});

const HERE = { lat: '37.5407', lon: '127.0793' };

describe('GET /courses/home', () => {
  const route = 'GET /courses/home';

  test('200 정상: 가까운 순 n개', async () => {
    expect(
      await invoke(getHomeCoursesHandler, route, { query: { ...HERE, n: '2' } }),
    ).toMatchSnapshot();
  });

  test('400 필수 쿼리(n) 누락', async () => {
    expect(await invoke(getHomeCoursesHandler, route, { query: HERE })).toMatchSnapshot();
  });
});

describe('GET /courses/course', () => {
  const route = 'GET /courses/course';

  test('200 정상: 길이순 정렬', async () => {
    expect(
      await invoke(handler, route, { query: { ...HERE, n: '3', sortBy: 'length' } }),
    ).toMatchSnapshot();
  });

  test('200 정상: 난이도 필터', async () => {
    expect(
      await invoke(handler, route, { query: { ...HERE, n: '3', difficulty: '상' } }),
    ).toMatchSnapshot();
  });

  test('400 쿼리 없음', async () => {
    expect(await invoke(handler, route, {})).toMatchSnapshot();
  });
});

describe('GET /courses/{courseId}', () => {
  const route = 'GET /courses/{courseId}';

  test('200 정상', async () => {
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

describe('GET /courses/{courseId}/coordinates', () => {
  const route = 'GET /courses/{courseId}/coordinates';

  test('200 정상', async () => {
    expect(
      await invoke(handler, route, { pathParameters: { courseId: COURSE_ID } }),
    ).toMatchSnapshot();
  });

  test('404 GPX 없음', async () => {
    expect(
      await invoke(handler, route, { pathParameters: { courseId: 'no_such_course' } }),
    ).toMatchSnapshot();
  });
});

describe('Courses 핸들러 공통', () => {
  test('404 핸들러에 없는 routeKey', async () => {
    expect(await invoke(handler, 'GET /courses', {})).toMatchSnapshot();
  });
});
