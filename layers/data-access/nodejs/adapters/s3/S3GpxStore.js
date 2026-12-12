/**
 * PORT_CONTRACTS.md 1절 · #45. S3의 gpx_files/{courseId}.gpx를 읽어 좌표 목록으로 바꾼다.
 * 파일이 없으면(NoSuchKey) null, 좌표가 잘못되면 DataIntegrityError, 그 밖의 S3 오류는 그대로 전파한다.
 */
const { GetObjectCommand } = require('@aws-sdk/client-s3');
const { parseCoordinates, requireParse } = require('../../shared/gpx');

const GPX_PREFIX = 'gpx_files/';

async function bodyToString(body) {
  if (body == null) return '';
  if (typeof body.transformToString === 'function') return body.transformToString('utf8');
  const chunks = [];
  for await (const chunk of body) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString('utf8');
}

class S3GpxStore {
  /**
   * @param {{ client: { send: Function }, bucketName: string,
   *   parse: (content:string) => Array<{lat:number, lon:number}> }} options
   */
  constructor({ client, bucketName, parse } = {}) {
    if (!client) throw new Error('S3GpxStore requires client');
    if (!bucketName) throw new Error('S3GpxStore requires bucketName');
    this.client = client;
    this.bucketName = bucketName;
    this.parse = requireParse('S3GpxStore', parse);
  }

  async getCoordinates(courseId) {
    let response;
    try {
      response = await this.client.send(
        new GetObjectCommand({ Bucket: this.bucketName, Key: `${GPX_PREFIX}${courseId}.gpx` }),
      );
    } catch (error) {
      if (error?.name === 'NoSuchKey') return null;
      throw error;
    }
    const content = await bodyToString(response.Body);
    // AS-IS와 같이 빈 파일은 없는 경로로 본다.
    if (!content) return null;
    return parseCoordinates(this.parse, courseId, content);
  }
}

module.exports = { S3GpxStore, GPX_PREFIX };
