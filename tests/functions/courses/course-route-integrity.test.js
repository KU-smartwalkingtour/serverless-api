/**
 * #45 · #48 · #52 회귀: CourseCatalog 핸들러(#52 이전 Courses 핸들러)의 좌표 조회가 GPX 중간점이 잘못되면 일부 경로(200)를 돌려주지 않고
 * 500으로 실패하는지 확인한다. 파일 부재(404)와도 구분한다. AWS SDK는 aws-sdk-client-mock으로 바꾼다.
 */
const { Readable } = require('stream');
const { mockClient } = require('aws-sdk-client-mock');
const { S3Client, GetObjectCommand } = require('@aws-sdk/client-s3');
const { invoke } = require('../../helpers/api-harness');
const { handler } = require('../../../services/course-catalog/handler');
const { COURSE_ID, gpxXml } = require('../../fixtures/courses');

const s3Mock = mockClient(S3Client);
const route = 'GET /courses/{courseId}/coordinates';
const MIDDLE_LAT = 'lat="37.6880123"';

const serve = (content) =>
  s3Mock
    .on(GetObjectCommand, { Key: `gpx_files/${COURSE_ID}.gpx` })
    .callsFake(() => ({ Body: Readable.from([Buffer.from(content)]) }));

beforeEach(() => {
  s3Mock.reset();
  s3Mock.onAnyCommand().rejects(new Error('테스트에 등록하지 않은 S3 호출'));
});
afterAll(() => s3Mock.restore());

test.each([
  ['위도 범위 초과', 'lat="95"'],
  ['위도 경계 바로 밖', 'lat="-90.0000001"'],
  ['숫자가 아닌 위도', 'lat="abc"'],
])('중간점이 %s이면 일부 경로 대신 500 UNEXPECTED_ERROR로 응답한다', async (_label, lat) => {
  serve(gpxXml.replace(MIDDLE_LAT, lat));

  const res = await invoke(handler, route, { pathParameters: { courseId: COURSE_ID } });

  expect(res.statusCode).toBe(500);
  expect(res.body.error.code).toBe('UNEXPECTED_ERROR');
  expect(s3Mock.commandCalls(GetObjectCommand)).toHaveLength(1);
});

test('경계값(위도 ±90, 경도 ±180)은 정상 좌표로 돌려준다', async () => {
  serve(
    gpxXml
      .replace('lat="37.6872001" lon="127.0464002"', 'lat="90" lon="-180"')
      .replace(MIDDLE_LAT, 'lat="-90"')
      .replace('lon="127.0471234"', 'lon="180"'),
  );

  const res = await invoke(handler, route, { pathParameters: { courseId: COURSE_ID } });

  expect(res.statusCode).toBe(200);
  expect(res.body).toEqual([
    { lat: 90, lon: -180 },
    { lat: -90, lon: 180 },
    { lat: 37.689146, lon: 127.048235 },
  ]);
});
