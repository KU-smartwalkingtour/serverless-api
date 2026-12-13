/**
 * UserActivity 도메인 Lambda (9개 Route). #52 · D1: 기존 User Lambda 중 개인 코스·걷기·위치 Route의
 * 라우팅·검증·오류 처리·응답 형식을 그대로 옮긴 Composition Root다. 규칙은 user-activity 유스케이스가 맡는다.
 */
const { DynamoCourseStore } = require('data-access/adapters/dynamo/DynamoCourseStore');
const { DynamoUserCourseStore } = require('data-access/adapters/dynamo/DynamoUserCourseStore');
const { DynamoWalkLog } = require('data-access/adapters/dynamo/DynamoWalkLog');
const { DynamoUserLocationStore } = require('data-access/adapters/dynamo/DynamoUserLocationStore');
const { logger } = require('../../src/utils/logger');
const { success, error } = require('../../src/utils/response');
const { ServerError, ERROR_CODES } = require('../../src/utils/error');
const { docClient, TABLES } = require('../../src/config/dynamodb');
const { validateBody, updateLocationSchema, logWalkSchema } = require('../../src/utils/validation');
const { requireUserId } = require('../../src/utils/auth');
const {
  makeListSavedCourses,
  makeSaveCourse,
  makeUnsaveCourse,
} = require('./application/savedCourses');
const {
  makeListRecentCourses,
  makeRecordRecentCourse,
  makeRemoveRecentCourse,
} = require('./application/recentCourses');
const { makeLogWalk } = require('./application/logWalk');
const { makeUpdateCoordinates } = require('./application/updateCoordinates');
const { makeGetStats } = require('./application/getStats');

// 환경 변수 누락은 기존처럼 요청 처리 중 500으로 드러나도록 요청마다 조립한다.
const client = docClient;
const stores = {
  courseStore: () => new DynamoCourseStore({ client, tableName: TABLES.COURSE_DATA }),
  userCourseStore: () => new DynamoUserCourseStore({ client, tableName: TABLES.USER_COURSE }),
  walkLog: () => new DynamoWalkLog({ client, tableName: TABLES.USER }),
  userLocationStore: () => new DynamoUserLocationStore({ client, tableName: TABLES.USER }),
};

/**
 * 기존 PUT recent-courses 응답의 data는 USER_COURSE 행 모양이다(CON-2).
 * 저장 키(sort_key) 노출은 이 HTTP 응답 변환에만 둔다.
 */
const legacyRecentRow = (userId, { course_id, viewed_at, updated_at }) => ({
  user_id: userId,
  sort_key: `RECENT#${course_id}`,
  course_id,
  viewed_at,
  updated_at,
});

const requireCourseId = (courseId) => {
  if (!courseId) throw new ServerError(ERROR_CODES.INVALID_INPUT, 400);
  return courseId;
};

const validated = (schema, body) => {
  const validation = validateBody(schema, body);
  if (!validation.success) {
    throw new ServerError(ERROR_CODES.VALIDATION_FAILED, 400, { errors: validation.errors });
  }
  return validation.data;
};

const ok = (result) => ({ result, statusCode: 200 });
const createdOr200 = (result, created) => ({ result, statusCode: created ? 201 : 200 });

/** routeKey → ({ userId, body, courseId }) => Promise<{ result, statusCode }> */
const ROUTES = {
  'PUT /user/coordinates': async ({ userId, body }) => {
    const { latitude, longitude } = validated(updateLocationSchema, body);
    return ok(
      await makeUpdateCoordinates({ userLocationStore: stores.userLocationStore() })({
        userId,
        latitude,
        longitude,
      }),
    );
  },

  'GET /user/stats': async ({ userId }) =>
    ok(await makeGetStats({ walkLog: stores.walkLog() })(userId)),

  'POST /user/stats/walk': async ({ userId, body }) => {
    const { distance_km } = validated(logWalkSchema, body);
    return ok(
      await makeLogWalk({ walkLog: stores.walkLog() })({ userId, distanceKm: distance_km }),
    );
  },

  'GET /user/courses/saved-courses': async ({ userId }) =>
    ok(
      await makeListSavedCourses({
        courseStore: stores.courseStore(),
        userCourseStore: stores.userCourseStore(),
      })(userId),
    ),

  'PUT /user/courses/saved-courses/{courseId}': async ({ userId, courseId }) => {
    const result = await makeSaveCourse({
      courseStore: stores.courseStore(),
      userCourseStore: stores.userCourseStore(),
    })({ userId, courseId: requireCourseId(courseId) });
    return createdOr200(result, result.created);
  },

  'DELETE /user/courses/saved-courses/{courseId}': async ({ userId, courseId }) =>
    ok(
      await makeUnsaveCourse({ userCourseStore: stores.userCourseStore() })({
        userId,
        courseId: requireCourseId(courseId),
      }),
    ),

  'GET /user/courses/recent-courses': async ({ userId }) =>
    ok(
      await makeListRecentCourses({
        courseStore: stores.courseStore(),
        userCourseStore: stores.userCourseStore(),
      })(userId),
    ),

  'PUT /user/courses/recent-courses/{courseId}': async ({ userId, courseId }) => {
    const { created, recent, message } = await makeRecordRecentCourse({
      courseStore: stores.courseStore(),
      userCourseStore: stores.userCourseStore(),
    })({ userId, courseId: requireCourseId(courseId) });
    return createdOr200({ message, data: legacyRecentRow(userId, recent), created }, created);
  },

  'DELETE /user/courses/recent-courses/{courseId}': async ({ userId, courseId }) =>
    ok(
      await makeRemoveRecentCourse({ userCourseStore: stores.userCourseStore() })({
        userId,
        courseId: requireCourseId(courseId),
      }),
    ),
};

exports.handler = async (event) => {
  const routeKey = event.routeKey;
  logger.info('UserActivity domain handler invoked', { routeKey });

  try {
    const userId = requireUserId(event);
    // 기존 User 핸들러처럼 GET을 포함한 모든 Route에서 잘못된 JSON을 거부한다.
    const body = event.body ? JSON.parse(event.body) : {};
    const courseId = (event.pathParameters || {}).courseId;

    const route = Object.hasOwn(ROUTES, routeKey) ? ROUTES[routeKey] : null;
    if (!route) {
      logger.warn('Route not found in UserActivity handler', { routeKey });
      throw new ServerError(ERROR_CODES.RESOURCE_NOT_FOUND, 404);
    }
    const { result, statusCode } = await route({ userId, body, courseId });
    return success(result, statusCode);
  } catch (err) {
    logger.error('UserActivity handler error', { error: err.message, stack: err.stack, routeKey });
    if (ServerError.isServerError(err)) {
      return error(err);
    }
    return error(new ServerError(ERROR_CODES.UNEXPECTED_ERROR, 500));
  }
};
