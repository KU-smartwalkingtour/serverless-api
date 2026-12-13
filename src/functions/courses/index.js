/**
 * Courses Lambda (기존 4개 Route). #48 · D6: HTTP 요청을 유스케이스 입력으로 바꾸고
 * 구체 어댑터를 조립하는 Composition Root다. 코스 규칙은 services/course-catalog 유스케이스가 맡는다.
 */
const { S3Client } = require('@aws-sdk/client-s3');
const { DynamoCourseStore } = require('data-access/adapters/dynamo/DynamoCourseStore');
const { S3GpxStore } = require('data-access/adapters/s3/S3GpxStore');
const { logger } = require('../../utils/logger');
const { success, error } = require('../../utils/response');
const { ServerError, ERROR_CODES } = require('../../utils/error');
const { docClient, TABLES } = require('../../config/dynamodb');
const { parseGpxCoordinates } = require('../../utils/course/gpx-coordinates');
const { makeGetHomeCourses } = require('../../../services/course-catalog/application/getHomeCourses');
const { makeSearchCourses } = require('../../../services/course-catalog/application/searchCourses');
const {
  makeGetCourseDetail,
} = require('../../../services/course-catalog/application/getCourseDetail');
const { makeGetCourseRoute } = require('../../../services/course-catalog/application/getCourseRoute');

const s3Client = new S3Client({ region: 'ap-northeast-2' });

// 기존 course-gpx.js(#48에서 제거)와 같은 규칙: Lambda에서는 GPX_BUCKET_NAME이 필수(앞뒤 공백 제거),
// 로컬에서는 대체 이름을 쓴다. 이름을 정하지 못하면 S3를 호출하기 전에 실패한다.
function getGpxBucketName() {
  const bucketName = process.env.GPX_BUCKET_NAME?.trim();
  if (bucketName) return bucketName;
  if (process.env.AWS_LAMBDA_FUNCTION_NAME) {
    throw new Error('GPX_BUCKET_NAME environment variable must be configured');
  }
  return 'local-gpx-bucket';
}

// 환경 변수 누락은 기존처럼 요청 처리 중 500으로 드러나도록 요청마다 조립한다.
const courseStore = () => new DynamoCourseStore({ client: docClient, tableName: TABLES.COURSE_DATA });
const gpxStore = () =>
  new S3GpxStore({ client: s3Client, bucketName: getGpxBucketName(), parse: parseGpxCoordinates });

exports.handler = async (event) => {
  const routeKey = event.routeKey;
  logger.info('Courses domain handler invoked', { routeKey });

  try {
    const query = event.queryStringParameters || {};
    const courseId = (event.pathParameters || {}).courseId;

    let result;

    switch (routeKey) {
      case 'GET /courses/home':
        result = await makeGetHomeCourses({ courseStore: courseStore() })(query);
        break;

      case 'GET /courses/course':
        result = await makeSearchCourses({ courseStore: courseStore() })(query);
        break;

      case 'GET /courses/{courseId}':
        if (!courseId) throw new ServerError(ERROR_CODES.INVALID_INPUT, 400);
        result = await makeGetCourseDetail({ courseStore: courseStore() })(courseId);
        break;

      case 'GET /courses/{courseId}/coordinates':
        if (!courseId) throw new ServerError(ERROR_CODES.INVALID_INPUT, 400);
        result = await makeGetCourseRoute({ gpxStore: gpxStore() })(courseId);
        break;

      default:
        logger.warn('Route not found in Courses handler', { routeKey });
        throw new ServerError(ERROR_CODES.RESOURCE_NOT_FOUND, 404);
    }

    return success(result);
  } catch (err) {
    logger.error('Courses handler error', { error: err.message, stack: err.stack, routeKey });
    if (ServerError.isServerError(err)) {
      return error(err);
    }
    return error(new ServerError(ERROR_CODES.UNEXPECTED_ERROR, 500));
  }
};
