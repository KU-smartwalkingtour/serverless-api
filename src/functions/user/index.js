/**
 * User Lambda (기존 13개 Route). #49 · D6: HTTP 요청을 유스케이스 입력으로 바꾸고 구체 어댑터를 조립하는
 * Composition Root다. 개인 코스·걷기·위치 규칙은 services/user-activity, 계정 규칙은 services/identity
 * 유스케이스가 맡는다. 두 서비스를 한 함수에서 조립하는 것은 #52에서 경로를 옮기기 전까지의 임시 예외다.
 */
const { DynamoCourseStore } = require('data-access/adapters/dynamo/DynamoCourseStore');
const { DynamoUserCourseStore } = require('data-access/adapters/dynamo/DynamoUserCourseStore');
const { DynamoUserProfileStore } = require('data-access/adapters/dynamo/DynamoUserProfileStore');
const { DynamoWalkLog } = require('data-access/adapters/dynamo/DynamoWalkLog');
const { DynamoUserLocationStore } = require('data-access/adapters/dynamo/DynamoUserLocationStore');
const { DynamoAuthTokenStore } = require('data-access/adapters/dynamo/DynamoAuthTokenStore');
const {
  DynamoPasswordCredentialStore,
} = require('data-access/adapters/dynamo/DynamoPasswordCredentialStore');
const { logger } = require('../../utils/logger');
const { success, error } = require('../../utils/response');
const { ServerError, ERROR_CODES } = require('../../utils/error');
const { docClient, TABLES } = require('../../config/dynamodb');
const { validateBody, updateLocationSchema, logWalkSchema } = require('../../utils/validation');
const { requireUserId } = require('../../utils/auth');
const {
  makeListSavedCourses,
  makeSaveCourse,
  makeUnsaveCourse,
} = require('../../../services/user-activity/application/savedCourses');
const {
  makeListRecentCourses,
  makeRecordRecentCourse,
  makeRemoveRecentCourse,
} = require('../../../services/user-activity/application/recentCourses');
const { makeLogWalk } = require('../../../services/user-activity/application/logWalk');
const {
  makeUpdateCoordinates,
} = require('../../../services/user-activity/application/updateCoordinates');
const { makeGetStats } = require('../../../services/user-activity/application/getStats');
const { makeGetProfile } = require('../../../services/identity/application/getProfile');
const { makeUpdateSettings } = require('../../../services/identity/application/updateSettings');
const { makeChangePassword } = require('../../../services/identity/application/changePassword');
const { makeWithdraw } = require('../../../services/identity/application/withdraw');

// 환경 변수 누락은 기존처럼 요청 처리 중 500으로 드러나도록 요청마다 조립한다.
const client = docClient;
const stores = {
  courseStore: () => new DynamoCourseStore({ client, tableName: TABLES.COURSE_DATA }),
  userCourseStore: () => new DynamoUserCourseStore({ client, tableName: TABLES.USER_COURSE }),
  userProfileStore: () => new DynamoUserProfileStore({ client, tableName: TABLES.USER }),
  walkLog: () => new DynamoWalkLog({ client, tableName: TABLES.USER }),
  userLocationStore: () => new DynamoUserLocationStore({ client, tableName: TABLES.USER }),
  authTokenStore: () => new DynamoAuthTokenStore({ client, tableName: TABLES.AUTH_DATA }),
  passwordCredentialStore: () =>
    new DynamoPasswordCredentialStore({ client, tableName: TABLES.AUTH_DATA }),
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
  'GET /user/profile': async ({ userId }) =>
    ok(
      await makeGetProfile({
        userProfileStore: stores.userProfileStore(),
        userCourseStore: stores.userCourseStore(),
      })(userId),
    ),

  'PATCH /user/settings': async ({ userId, body }) =>
    ok(await makeUpdateSettings({ userProfileStore: stores.userProfileStore() })(userId, body)),

  'PATCH /user/password': async ({ userId, body }) =>
    ok(
      await makeChangePassword({ passwordCredentialStore: stores.passwordCredentialStore() })(
        userId,
        body,
      ),
    ),

  'DELETE /user/withdraw': async ({ userId }) =>
    ok(
      await makeWithdraw({
        userProfileStore: stores.userProfileStore(),
        authTokenStore: stores.authTokenStore(),
      })(userId),
    ),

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
  logger.info('User domain handler invoked', { routeKey });

  try {
    const userId = requireUserId(event);
    const body = event.body ? JSON.parse(event.body) : {};
    const courseId = (event.pathParameters || {}).courseId;

    const route = Object.hasOwn(ROUTES, routeKey) ? ROUTES[routeKey] : null;
    if (!route) {
      logger.warn('Route not found in User handler', { routeKey });
      throw new ServerError(ERROR_CODES.RESOURCE_NOT_FOUND, 404);
    }
    const { result, statusCode } = await route({ userId, body, courseId });
    return success(result, statusCode);
  } catch (err) {
    logger.error('User handler error', { error: err.message, stack: err.stack, routeKey });
    if (ServerError.isServerError(err)) {
      return error(err);
    }
    return error(new ServerError(ERROR_CODES.UNEXPECTED_ERROR, 500));
  }
};
