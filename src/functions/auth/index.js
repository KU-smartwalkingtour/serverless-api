/**
 * Auth Lambda (기존 6개 Route). #49 · D6: HTTP 요청을 identity 유스케이스 입력으로 바꾸고
 * Cognito·프로필 어댑터를 조립하는 Composition Root다.
 */
const { CognitoIdentityProviderClient } = require('@aws-sdk/client-cognito-identity-provider');
const { DynamoUserProfileStore } = require('data-access/adapters/dynamo/DynamoUserProfileStore');
const {
  CognitoIdentityProvider,
} = require('../../../services/identity/adapters/cognito/CognitoIdentityProvider');
const { logger } = require('../../utils/logger');
const { success, error } = require('../../utils/response');
const { ServerError, ERROR_CODES } = require('../../utils/error');
const { docClient, TABLES } = require('../../config/dynamodb');
const { getAccessToken } = require('../../utils/auth');
const { makeRegister } = require('../../../services/identity/application/register');
const {
  makeLogin,
  makeRefreshToken,
  makeLogout,
} = require('../../../services/identity/application/session');
const {
  makeSendPasswordReset,
  makeConfirmPasswordReset,
} = require('../../../services/identity/application/passwordReset');

// 기존 authService와 같은 리전과 환경 변수를 쓴다.
const cognitoClient = new CognitoIdentityProviderClient({ region: 'ap-northeast-2' });
const { env } = process;
const identityProvider = () =>
  new CognitoIdentityProvider({
    client: cognitoClient,
    clientId: env.COGNITO_CLIENT_ID,
    userPoolId: env.COGNITO_USER_POOL_ID,
  });
const userProfileStore = () =>
  new DynamoUserProfileStore({ client: docClient, tableName: TABLES.USER });

/** routeKey → ({ event, body }) => Promise<{ result, statusCode? }> */
const ROUTES = {
  'POST /auth/register': async ({ body }) => ({
    result: await makeRegister({
      identityProvider: identityProvider(),
      userProfileStore: userProfileStore(),
    })(body),
    statusCode: 201,
  }),
  'POST /auth/login': async ({ body }) => ({
    result: await makeLogin({
      identityProvider: identityProvider(),
      userProfileStore: userProfileStore(),
    })(body),
  }),
  'POST /auth/refresh-token': async ({ body }) => ({
    result: await makeRefreshToken({ identityProvider: identityProvider() })(body),
  }),
  'POST /auth/logout': async ({ event }) => {
    const accessToken = getAccessToken(event);
    if (!accessToken) {
      throw new ServerError(ERROR_CODES.UNAUTHORIZED, 401, { message: '토큰이 필요합니다.' });
    }
    return { result: await makeLogout({ identityProvider: identityProvider() })(accessToken) };
  },
  'POST /auth/forgot-password/send': async ({ body }) => ({
    result: await makeSendPasswordReset({ identityProvider: identityProvider() })(body),
  }),
  'POST /auth/forgot-password/verify': async ({ body }) => ({
    result: await makeConfirmPasswordReset({ identityProvider: identityProvider() })(body),
  }),
};

exports.handler = async (event) => {
  // API Gateway V2의 routeKey (예: "POST /auth/login")
  const routeKey = event.routeKey;
  logger.info('Auth domain handler invoked', { routeKey });

  try {
    const body = event.body ? JSON.parse(event.body) : {};
    const route = Object.hasOwn(ROUTES, routeKey) ? ROUTES[routeKey] : null;
    if (!route) {
      logger.warn('Route not found in Auth handler', { routeKey });
      throw new ServerError(ERROR_CODES.RESOURCE_NOT_FOUND, 404);
    }
    const { result, statusCode = 200 } = await route({ event, body });
    return success(result, statusCode);
  } catch (err) {
    logger.error('Auth handler error', { error: err.message, stack: err.stack, routeKey });
    if (ServerError.isServerError(err)) {
      return error(err);
    }
    return error(new ServerError(ERROR_CODES.UNEXPECTED_ERROR, 500));
  }
};
