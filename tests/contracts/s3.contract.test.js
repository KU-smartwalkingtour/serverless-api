/** #45 S3GpxStore에 메모리 구현과 같은 GpxStore 계약을 적용한다. S3는 aws-sdk-client-mock으로 바꾼다. */
const { Readable } = require('stream');
const { S3Client, GetObjectCommand } = require('@aws-sdk/client-s3');
const { mockClient } = require('aws-sdk-client-mock');
const { S3GpxStore } = require('data-access/adapters/s3/S3GpxStore');
const { parseGpxCoordinates } = require('../../src/utils/course/gpx-coordinates');
const { describeGpxStoreContract } = require('./gpxStore.contract');

const BUCKET = 'gpx-contract-test';
const s3Mock = mockClient(S3Client);
const client = new S3Client({ region: 'ap-northeast-2' });

afterAll(() => {
  s3Mock.restore();
  client.destroy();
});

describeGpxStoreContract('S3GpxStore', ({ files }) => {
  s3Mock.reset();
  s3Mock
    .on(GetObjectCommand)
    .rejects(Object.assign(new Error('The specified key does not exist.'), { name: 'NoSuchKey' }));
  for (const [courseId, content] of Object.entries(files)) {
    s3Mock
      .on(GetObjectCommand, { Bucket: BUCKET, Key: `gpx_files/${courseId}.gpx` })
      .callsFake(() => ({ Body: Readable.from([Buffer.from(content)]) }));
  }
  return {
    store: new S3GpxStore({ client, bucketName: BUCKET, parse: parseGpxCoordinates }),
    cleanup: () => s3Mock.reset(),
  };
});
