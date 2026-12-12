const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
const { DynamoDBDocumentClient } = require('@aws-sdk/lib-dynamodb');

const client = new DynamoDBClient({
  region: process.env.AWS_REGION || 'ap-northeast-2',
});

const docClient = DynamoDBDocumentClient.from(client, {
  marshallOptions: {
    removeUndefinedValues: true,
  },
});

function resolveTableName(envKey, localFallback) {
  const tableName = process.env[envKey]?.trim();
  if (tableName) return tableName;
  if (process.env.AWS_LAMBDA_FUNCTION_NAME) {
    throw new Error(`${envKey} environment variable must be configured`);
  }
  return localFallback;
}

const TABLES = {
  get USER() {
    return resolveTableName('USER_TABLE_NAME', 'local-USER_TABLE');
  },
  get AUTH_DATA() {
    return resolveTableName('AUTH_DATA_TABLE_NAME', 'local-AUTH_DATA_TABLE');
  },
  get COURSE_DATA() {
    return resolveTableName('COURSE_DATA_TABLE_NAME', 'local-COURSE_DATA_TABLE');
  },
  get USER_COURSE() {
    return resolveTableName('USER_COURSE_TABLE_NAME', 'local-USER_COURSE_TABLE');
  },
};

// GSI Names
const GSI = {
  SAVED_COURSE: 'usercourse_saved_at_index',
  RECENT_COURSE: 'usercourse_updated_at_index',
};

module.exports = {
  docClient,
  get TABLE_NAME() {
    return TABLES.COURSE_DATA;
  },
  TABLES,
  GSI,
};
