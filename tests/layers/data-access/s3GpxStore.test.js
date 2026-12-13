/** #45 S3GpxStore 전용 검사: 요청 모양, 오류 전파, 조립 조건, Layer 의존성. */
const fs = require('fs');
const path = require('path');
const { Readable } = require('stream');
const { S3Client, GetObjectCommand } = require('@aws-sdk/client-s3');
const { mockClient } = require('aws-sdk-client-mock');
const { assertImplements } = require('data-access/ports');
const { S3GpxStore } = require('data-access/adapters/s3/S3GpxStore');
const { InMemoryGpxStore } = require('data-access/adapters/memory/InMemoryGpxStore');
const { DataIntegrityError } = require('data-access/shared/errors');
const { parseGpxCoordinates } = require('../../../src/utils/course/gpx-coordinates');
const { gpxXml } = require('../../fixtures/courses');

const s3Mock = mockClient(S3Client);
const client = new S3Client({ region: 'ap-northeast-2' });
const store = new S3GpxStore({ client, bucketName: 'gpx-test', parse: parseGpxCoordinates });
const inputs = () => s3Mock.commandCalls(GetObjectCommand).map((call) => call.args[0].input);

beforeEach(() => {
  s3Mock.reset();
  s3Mock.onAnyCommand().rejects(new Error('예상하지 않은 명령'));
});
afterAll(() => {
  s3Mock.restore();
  client.destroy();
});

test('GpxStore 포트를 구현하고 gpx_files/{courseId}.gpx를 한 번 읽는다', async () => {
  s3Mock.on(GetObjectCommand).resolves({ Body: Readable.from([Buffer.from(gpxXml)]) });

  expect(assertImplements('GpxStore', store)).toBe(store);
  // 기대값은 AS-IS 파서 결과(소수점 여섯 자리 반올림, 원래 순서)다.
  expect(await store.getCoordinates('seoultrail_1')).toEqual([
    { lat: 37.6872, lon: 127.0464 },
    { lat: 37.688012, lon: 127.047123 },
    { lat: 37.689146, lon: 127.048235 },
  ]);
  expect(inputs()).toEqual([{ Bucket: 'gpx-test', Key: 'gpx_files/seoultrail_1.gpx' }]);
});

test('SDK 스트림의 transformToString 본문도 읽는다', async () => {
  s3Mock.on(GetObjectCommand).resolves({ Body: { transformToString: async () => gpxXml } });

  expect(await store.getCoordinates('seoultrail_1')).toHaveLength(3);
});

test('빈 파일은 기존 서비스처럼 없는 경로(null)로 본다', async () => {
  s3Mock.on(GetObjectCommand).resolves({ Body: Readable.from([]) });

  await expect(store.getCoordinates('empty')).resolves.toBeNull();
});

test('NoSuchKey가 아닌 S3 오류는 그대로 전파한다', async () => {
  const error = Object.assign(new Error('Access Denied'), { name: 'AccessDenied' });
  s3Mock.on(GetObjectCommand).rejects(error);

  await expect(store.getCoordinates('x')).rejects.toBe(error);
});

test('잘못된 좌표 거부는 원인 오류를 cause로 남긴다', async () => {
  const bad = gpxXml.replace('lat="37.6880123"', 'lat="95"');
  s3Mock.on(GetObjectCommand).resolves({ Body: Readable.from([Buffer.from(bad)]) });

  const error = await store.getCoordinates('bad').catch((e) => e);
  expect(error).toBeInstanceOf(DataIntegrityError);
  expect(error.cause?.name).toBe('InvalidGpxCoordinateError');
});

test('숫자가 아닌 중간점은 S3 경로에서도 원인 오류를 남기고 거부한다', async () => {
  const bad = gpxXml.replace('lat="37.6880123"', 'lat="abc"');
  s3Mock.on(GetObjectCommand).resolves({ Body: Readable.from([Buffer.from(bad)]) });

  const error = await store.getCoordinates('bad').catch((e) => e);
  expect(error).toBeInstanceOf(DataIntegrityError);
  expect(error.cause?.name).toBe('InvalidGpxCoordinateError');
});

test('주입한 파서의 결과도 경계 검사를 거친다', async () => {
  s3Mock.on(GetObjectCommand).resolves({ Body: Readable.from([Buffer.from('gpx')]) });
  const loose = new S3GpxStore({
    client,
    bucketName: 'gpx-test',
    parse: () => [{ lat: 37, lon: 200 }],
  });

  await expect(loose.getCoordinates('x')).rejects.toBeInstanceOf(DataIntegrityError);
});

test.each([
  [{ bucketName: 'b', parse: parseGpxCoordinates }, 'client'],
  [{ client, parse: parseGpxCoordinates }, 'bucketName'],
  [{ client, bucketName: 'b' }, 'parse'],
])('조립에 필요한 값이 없으면 생성 시점에 거부한다 (%#)', (options, missing) => {
  expect(() => new S3GpxStore(options)).toThrow(missing);
});

test('메모리 구현도 원문이 있으면 파서 주입을 요구한다', () => {
  expect(() => new InMemoryGpxStore({ files: { a: gpxXml } })).toThrow('parse');
});

test('Layer 코드는 GPX·XML 라이브러리를 불러오지 않는다', () => {
  const root = path.resolve(__dirname, '../../../layers/data-access/nodejs');
  const files = [];
  const walk = (dir) =>
    fs.readdirSync(dir, { withFileTypes: true }).forEach((entry) => {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.js')) files.push(full);
    });
  walk(root);
  const offenders = files.filter((file) =>
    /require\(['"](@tmcw\/togeojson|@xmldom\/xmldom|gpx-parse|xml2js)['"]\)/.test(
      fs.readFileSync(file, 'utf8'),
    ),
  );
  expect(offenders).toEqual([]);
});
