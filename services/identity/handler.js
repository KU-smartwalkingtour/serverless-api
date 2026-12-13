/**
 * Identity 도메인 Lambda (10개 Route). #52 · D1: 기존 Auth Lambda 6개 Route와 User Lambda의 계정 Route 4개의
 * 라우팅·검증·오류 처리·응답 형식을 그대로 옮긴 Composition Root다. 계정 규칙은 identity 유스케이스가 맡는다.
 * UserCourseStore는 프로필의 개수 조회(getCounts)에만 쓴다.
 */
const { CognitoIdentityProviderClient } = require('@aws-sdk/client-cognito-identity-provider');
const { DynamoUserProfileStore } = require('data-access/adapters/dynamo/DynamoUserProfileStore');
const { DynamoUserCourseStore } = require('data-access/adapters/dynamo/DynamoUserCourseStore');
const { DynamoAuthTokenStore } = require('data-access/adapters/dynamo/DynamoAuthTokenStore');
const {
  DynamoPasswordCredentialStore,
} = require('data-access/adapters/dynamo/DynamoPasswordCredentialStore');
const { CognitoIdentityProvider } = require('./adapters/cognito/CognitoIdentityProvider');
const { logger } = require('../../src/utils/logger');
const { success, error } = require('../../src/utils/response');
const { ServerError, ERROR_CODES } = require('../../src/utils/error');
const { docClient, TABLES } = require('../../src/config/dynamodb');
const { requireUserId, getAccessToken } = require('../../src/utils/auth');
const { makeRegister } = require('./application/register');
const { makeLogin, makeRefreshToken, makeLogout } = require('./application/session');
const { makeSendPasswordReset, makeConfirmPasswordReset } = require('./application/passwordReset');
const { makeGetProfile } = require('./application/getProfile');
const { makeUpdateSettings } = require('./application/updateSettings');
const { makeChangePassword } = require('./application/changePassword');
const { makeWithdraw } = require('./application/withdraw');

// 기존 authService와 같은 리전과 환경 변수를 쓴다.
const cognitoClient = new CognitoIdentityProviderClient({ region: 'ap-northeast-2' });
const { env } = process;

// 환경 변수 누락은 기존처럼 요청 처리 중 500으로 드러나도록 요청마다 조립한다.
const client = docClient;
const stores = {
  identityProvider: () =>
    new CognitoIdentityProvider({
      client: cognitoClient,
      clientId: env.COGNITO_CLIENT_ID,
      userPoolId: env.COGNITO_USER_POOL_ID,
    }),
  userProfileStore: () => new DynamoUserProfileStore({ client, tableName: TABLES.USER }),
  userCourseStore: () => new DynamoUserCourseStore({ client, tableName: TABLES.USER_COURSE }),
  authTokenStore: () => new DynamoAuthTokenStore({ client, tableName: TABLES.AUTH_DATA }),
  passwordCredentialStore: () =>
    new DynamoPasswordCredentialStore({ client, tableName: TABLES.AUTH_DATA }),
};

const ok = (result) => ({ result, statusCode: 200 });

/**
 * 로그인한 사용자 Route(기존 User Lambda). 사용자 확인 → JSON 본문 해석 순서도 기존과 같다.
 * routeKey → ({ userId, body }) => Promise<{ result, statusCode }>
 */
const USER_ROUTES = {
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
        userCourseStore: stores.userCourseStore(),
        userProfileStore: stores.userProfileStore(),
        authTokenStore: stores.authTokenStore(),
        identityProvider: stores.identityProvider(),
      })(userId),
    ),
};

/** 인증 Route(기존 Auth Lambda). routeKey → ({ event, body }) => Promise<{ result, statusCode }> */
const AUTH_ROUTES = {
  'POST /auth/register': async ({ body }) => ({
    result: await makeRegister({
      identityProvider: stores.identityProvider(),
      userProfileStore: stores.userProfileStore(),
    })(body),
    statusCode: 201,
  }),
  'POST /auth/login': async ({ body }) =>
    ok(
      await makeLogin({
        identityProvider: stores.identityProvider(),
        userProfileStore: stores.userProfileStore(),
      })(body),
    ),
  'POST /auth/refresh-token': async ({ body }) =>
    ok(await makeRefreshToken({ identityProvider: stores.identityProvider() })(body)),
  'POST /auth/logout': async ({ event }) => {
    const accessToken = getAccessToken(event);
    if (!accessToken) {
      throw new ServerError(ERROR_CODES.UNAUTHORIZED, 401, { message: '토큰이 필요합니다.' });
    }
    return ok(await makeLogout({ identityProvider: stores.identityProvider() })(accessToken));
  },
  'POST /auth/forgot-password/send': async ({ body }) =>
    ok(await makeSendPasswordReset({ identityProvider: stores.identityProvider() })(body)),
  'POST /auth/forgot-password/verify': async ({ body }) =>
    ok(await makeConfirmPasswordReset({ identityProvider: stores.identityProvider() })(body)),
};

const parseBody = (event) => (event.body ? JSON.parse(event.body) : {});

exports.handler = async (event) => {
  const routeKey = event.routeKey;
  logger.info('Identity domain handler invoked', { routeKey });

  try {
    let response;
    if (Object.hasOwn(USER_ROUTES, routeKey)) {
      const userId = requireUserId(event);
      // 기존 User 핸들러처럼 GET을 포함한 모든 Route에서 잘못된 JSON을 거부한다.
      const body = parseBody(event);
      response = await USER_ROUTES[routeKey]({ userId, body });
    } else if (Object.hasOwn(AUTH_ROUTES, routeKey)) {
      const body = parseBody(event);
      response = await AUTH_ROUTES[routeKey]({ event, body });
    } else {
      logger.warn('Route not found in Identity handler', { routeKey });
      throw new ServerError(ERROR_CODES.RESOURCE_NOT_FOUND, 404);
    }
    return success(response.result, response.statusCode);
  } catch (err) {
    logger.error('Identity handler error', { error: err.message, stack: err.stack, routeKey });
    if (ServerError.isServerError(err)) {
      return error(err);
    }
    return error(new ServerError(ERROR_CODES.UNEXPECTED_ERROR, 500));
  }
};
