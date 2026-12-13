/**
 * CourseCatalog 도메인 Lambda (4개 Route). #52 · D1: 기존 Courses Lambda의 라우팅·검증·오류 처리·응답 형식을
 * 그대로 옮긴 Composition Root다. CourseStore·GpxStore·UserCourseStore 어댑터만 조립하고 코스 규칙은 유스케이스가 맡는다.
 * #55 · D13: 상세·좌표 조회는 로그인 사용자의 최근 본 코스를 UserCourseStore.recordRecent로 기록한다.
 * 비로그인 조회도 허용하므로 사용자 ID는 getUserId로 읽고(없으면 기록 생략), 기록 실패는 공통 500이다.
 */
const { S3Client } = require('@aws-sdk/client-s3');
const { DynamoCourseStore } = require('data-access/adapters/dynamo/DynamoCourseStore');
const { DynamoUserCourseStore } = require('data-access/adapters/dynamo/DynamoUserCourseStore');
const { S3GpxStore } = require('data-access/adapters/s3/S3GpxStore');
const { logger } = require('../../src/utils/logger');
const { success, error } = require('../../src/utils/response');
const { ServerError, ERROR_CODES } = require('../../src/utils/error');
const { docClient, TABLES } = require('../../src/config/dynamodb');
const { getUserId } = require('../../src/utils/auth');
const { parseGpxCoordinates } = require('../../src/utils/course/gpx-coordinates');
const { makeGetHomeCourses } = require('./application/getHomeCourses');
const { makeSearchCourses } = require('./application/searchCourses');
const { makeGetCourseDetail } = require('./application/getCourseDetail');
const { makeGetCourseRoute } = require('./application/getCourseRoute');

const s3Client = new S3Client({ region: 'ap-northeast-2' });

// 기존 Courses 핸들러와 같은 규칙: Lambda에서는 GPX_BUCKET_NAME이 필수(앞뒤 공백 제거),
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
const courseStore = () =>
  new DynamoCourseStore({ client: docClient, tableName: TABLES.COURSE_DATA });
const gpxStore = () =>
  new S3GpxStore({ client: s3Client, bucketName: getGpxBucketName(), parse: parseGpxCoordinates });
// #55: 최근 본 코스 기록은 로그인 사용자만 하므로 비로그인 조회는 USER_COURSE 설정에 의존하지 않는다.
const userCourseStoreFor = (userId) =>
  userId ? new DynamoUserCourseStore({ client: docClient, tableName: TABLES.USER_COURSE }) : null;

exports.handler = async (event) => {
  const routeKey = event.routeKey;
  logger.info('CourseCatalog domain handler invoked', { routeKey });

  try {
    const query = event.queryStringParameters || {};
    const courseId = (event.pathParameters || {}).courseId;
    // 상세·좌표는 비로그인도 허용한다. 사용자 ID가 없으면 최근 본 코스 기록만 건너뛴다(requireUserId 아님).
    const userId = getUserId(event);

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
        result = await makeGetCourseDetail({
          courseStore: courseStore(),
          userCourseStore: userCourseStoreFor(userId),
        })(courseId, { userId });
        break;

      case 'GET /courses/{courseId}/coordinates':
        if (!courseId) throw new ServerError(ERROR_CODES.INVALID_INPUT, 400);
        result = await makeGetCourseRoute({
          gpxStore: gpxStore(),
          userCourseStore: userCourseStoreFor(userId),
        })(courseId, { userId });
        break;

      default:
        logger.warn('Route not found in CourseCatalog handler', { routeKey });
        throw new ServerError(ERROR_CODES.RESOURCE_NOT_FOUND, 404);
    }

    return success(result);
  } catch (err) {
    logger.error('CourseCatalog handler error', { error: err.message, stack: err.stack, routeKey });
    if (ServerError.isServerError(err)) {
      return error(err);
    }
    return error(new ServerError(ERROR_CODES.UNEXPECTED_ERROR, 500));
  }
};
