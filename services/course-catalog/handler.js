/** #116 · P1 2절, PORT_CONTRACTS 1절. */
const { logger } = require('../../src/utils/logger');
const { success, error } = require('../../src/utils/response');
const { ServerError, ERROR_CODES } = require('../../src/utils/error');
const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
const { DynamoDBDocumentClient } = require('@aws-sdk/lib-dynamodb');
const { DynamoCourseStore } = require('data-access/adapters/dynamo/DynamoCourseStore');
const { makeGetHomeCourses } = require('./application/getHomeCourses');

const client = DynamoDBDocumentClient.from(
  new DynamoDBClient({ region: process.env.AWS_REGION || 'ap-northeast-2' }),
);

exports.handler = async (event) => {
  const { routeKey } = event;
  try {
    if (routeKey !== 'GET /courses/home')
      throw new ServerError(ERROR_CODES.RESOURCE_NOT_FOUND, 404);
    const getHomeCourses = makeGetHomeCourses({
      courseStore: new DynamoCourseStore({ client, tableName: process.env.COURSE_DATA_TABLE_NAME }),
    });
    return success(await getHomeCourses(event.queryStringParameters || {}));
  } catch (err) {
    logger.error('Handler error', { error: err.message, stack: err.stack, routeKey });
    return error(
      ServerError.isServerError(err) ? err : new ServerError(ERROR_CODES.UNEXPECTED_ERROR, 500),
    );
  }
};
