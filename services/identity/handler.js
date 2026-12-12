/** #116 · P1 2절, PORT_CONTRACTS 1절. */
const { logger } = require('../../src/utils/logger');
const { success, error } = require('../../src/utils/response');
const { ServerError, ERROR_CODES } = require('../../src/utils/error');
const { requireUserId } = require('../../src/utils/auth');
const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
const { DynamoDBDocumentClient } = require('@aws-sdk/lib-dynamodb');
const { DynamoUserProfileStore } = require('data-access/adapters/dynamo/DynamoUserProfileStore');
const { DynamoUserCourseStore } = require('data-access/adapters/dynamo/DynamoUserCourseStore');
const { makeGetProfile } = require('./application/getProfile');

const client = DynamoDBDocumentClient.from(
  new DynamoDBClient({ region: process.env.AWS_REGION || 'ap-northeast-2' }),
);

exports.handler = async (event) => {
  const { routeKey } = event;
  try {
    if (routeKey !== 'GET /user/profile')
      throw new ServerError(ERROR_CODES.RESOURCE_NOT_FOUND, 404);
    const userId = requireUserId(event);
    // 기존 User 핸들러는 GET에서도 잘못된 JSON을 거부한다.
    if (event.body) JSON.parse(event.body);
    const getProfile = makeGetProfile({
      userProfileStore: new DynamoUserProfileStore({
        client,
        tableName: process.env.USER_TABLE_NAME,
      }),
      userCourseStore: new DynamoUserCourseStore({
        client,
        tableName: process.env.USER_COURSE_TABLE_NAME,
      }),
    });
    return success(await getProfile(userId));
  } catch (err) {
    logger.error('Handler error', { error: err.message, stack: err.stack, routeKey });
    return error(
      ServerError.isServerError(err) ? err : new ServerError(ERROR_CODES.UNEXPECTED_ERROR, 500),
    );
  }
};
