/**
 * #40 응답 스냅샷: 인증·계정 (Identity 도메인 Lambda 10개 Route. #52 이전 Auth Lambda 6개, User Lambda 중 4개)과
 * /user 아래 13개 Route(Identity 4개, UserActivity 9개)의 401(인증 정보 없음) 응답.
 * describe 이름은 sst.config.ts의 routeKey와 같아야 한다(route-coverage.test.js가 확인).
 *
 * 401 참고: 실제 배포에서는 JWT Authorizer가 붙은 Route에 토큰이 없으면 API Gateway가 Lambda를 부르기 전에
 * 401을 돌려준다. 여기서 기록하는 401은 authorizer 정보 없이 Lambda가 호출됐을 때의 Lambda 응답이다.
 */
const { USER_ID, awsError, invoke, useFixedClock } = require('../helpers/api-harness');

const { mockClient } = require('aws-sdk-client-mock');
const {
  DynamoDBDocumentClient,
  BatchWriteCommand,
  GetCommand,
  QueryCommand,
  PutCommand,
  UpdateCommand,
} = require('@aws-sdk/lib-dynamodb');
const {
  CognitoIdentityProviderClient,
  SignUpCommand,
  AdminConfirmSignUpCommand,
  AdminUpdateUserAttributesCommand,
  AdminDisableUserCommand,
  AdminUserGlobalSignOutCommand,
  InitiateAuthCommand,
  GlobalSignOutCommand,
  ForgotPasswordCommand,
  ConfirmForgotPasswordCommand,
  ChangePasswordCommand,
} = require('@aws-sdk/client-cognito-identity-provider');

const identity = require('../../services/identity/handler');
const userActivity = require('../../services/user-activity/handler');
const { TABLES } = require('../../src/config/dynamodb');
const {
  USER_EMAIL,
  COGNITO_SUB,
  CURRENT_PASSWORD,
  userInfoItem,
  authenticationResult,
  fakeExternalApis,
} = require('../fixtures/api');
const { loadSstConfig } = require('../helpers/load-sst-config');

jest.mock('axios', () => ({ get: jest.fn() }));
const axios = require('axios');

const ddbMock = mockClient(DynamoDBDocumentClient);
const cognitoMock = mockClient(CognitoIdentityProviderClient);

useFixedClock();

const userKey = (sortKey) => ({
  TableName: TABLES.USER,
  Key: { user_id: USER_ID, sort_key: sortKey },
});

beforeEach(() => {
  ddbMock.reset();
  cognitoMock.reset();
  axios.get.mockReset().mockImplementation(fakeExternalApis());

  // 일반 규칙을 먼저, 특정 입력 규칙을 나중에 등록한다.
  ddbMock.onAnyCommand().rejects(new Error('테스트에 등록하지 않은 DynamoDB 호출'));
  cognitoMock.onAnyCommand().rejects(new Error('테스트에 등록하지 않은 Cognito 호출'));
});

// ---------------------------------------------------------------------------
// Identity Lambda: 인증 (#52 이전 Auth Lambda)
// ---------------------------------------------------------------------------

describe('POST /auth/register', () => {
  const route = 'POST /auth/register';

  test('201 정상', async () => {
    cognitoMock.on(SignUpCommand).resolves({ UserSub: COGNITO_SUB, UserConfirmed: false });
    cognitoMock.on(AdminConfirmSignUpCommand).resolves({});
    cognitoMock.on(AdminUpdateUserAttributesCommand).resolves({});
    ddbMock.on(PutCommand, { TableName: TABLES.USER }).resolves({});
    expect(
      await invoke(identity.handler, route, {
        userId: null,
        body: { email: USER_EMAIL, password: 'password-1234', nickname: '산책러' },
      }),
    ).toMatchSnapshot();
  });

  // 현재 동작 기록: zod 4에서 error.errors가 없어 details.errors가 빠진 빈 객체로 나간다.
  test('400 입력 검증 실패', async () => {
    expect(
      await invoke(identity.handler, route, {
        userId: null,
        body: { email: 'not-an-email', password: 'short' },
      }),
    ).toMatchSnapshot();
  });
});

describe('POST /auth/login', () => {
  const route = 'POST /auth/login';
  const body = { email: USER_EMAIL, password: 'password-1234' };

  // #59: 로그인 보정 경로가 프로필 행을 강한 일관성으로 읽어 탈퇴 상태인지 본다.
  const profileOf = (item) =>
    ddbMock
      .on(GetCommand, {
        TableName: TABLES.USER,
        Key: { user_id: COGNITO_SUB, sort_key: 'USER_INFO_ITEM' },
      })
      .resolves({ Item: item });

  test('200 정상', async () => {
    cognitoMock.on(InitiateAuthCommand).resolves({ AuthenticationResult: authenticationResult() });
    ddbMock
      .on(QueryCommand, { TableName: TABLES.USER, IndexName: 'EmailIndex' })
      .resolves({ Items: [userInfoItem(COGNITO_SUB)] });
    profileOf(userInfoItem(COGNITO_SUB));
    expect(await invoke(identity.handler, route, { userId: null, body })).toMatchSnapshot();
  });

  test('401 탈퇴한 사용자(#59 로그인 보정): 토큰을 주지 않고 계정 차단을 다시 실행한다', async () => {
    const withdrawn = { ...userInfoItem(COGNITO_SUB), is_active: false };
    cognitoMock.on(InitiateAuthCommand).resolves({ AuthenticationResult: authenticationResult() });
    cognitoMock.on(AdminDisableUserCommand).resolves({});
    cognitoMock.on(AdminUserGlobalSignOutCommand).resolves({});
    ddbMock
      .on(QueryCommand, { TableName: TABLES.USER, IndexName: 'EmailIndex' })
      .resolves({ Items: [withdrawn] });
    profileOf(withdrawn);
    expect(await invoke(identity.handler, route, { userId: null, body })).toMatchSnapshot();
    expect(cognitoMock.commandCalls(AdminDisableUserCommand)).toHaveLength(1);
    expect(cognitoMock.commandCalls(AdminUserGlobalSignOutCommand)).toHaveLength(1);
  });

  test('400 입력 검증 실패', async () => {
    expect(
      await invoke(identity.handler, route, { userId: null, body: { email: USER_EMAIL } }),
    ).toMatchSnapshot();
  });

  test('401 비밀번호 불일치', async () => {
    cognitoMock
      .on(InitiateAuthCommand)
      .rejects(awsError('NotAuthorizedException', 'Incorrect username or password.'));
    expect(await invoke(identity.handler, route, { userId: null, body })).toMatchSnapshot();
  });

  // 현재 동작 기록: JSON.parse 실패가 ServerError가 아니어서 400 대신 500이 된다.
  test('400 의도, 현재 500: 본문이 JSON이 아님', async () => {
    expect(
      await invoke(identity.handler, route, { userId: null, body: '{"email":' }),
    ).toMatchSnapshot();
  });
});

describe('POST /auth/refresh-token', () => {
  const route = 'POST /auth/refresh-token';

  test('200 정상', async () => {
    const { RefreshToken, ...rest } = authenticationResult();
    cognitoMock.on(InitiateAuthCommand).resolves({ AuthenticationResult: rest });
    expect(
      await invoke(identity.handler, route, { userId: null, body: { refreshToken: RefreshToken } }),
    ).toMatchSnapshot();
  });

  test('400 입력 검증 실패', async () => {
    expect(await invoke(identity.handler, route, { userId: null, body: {} })).toMatchSnapshot();
  });
});

describe('POST /auth/forgot-password/send', () => {
  const route = 'POST /auth/forgot-password/send';

  test('200 정상', async () => {
    cognitoMock.on(ForgotPasswordCommand).resolves({});
    expect(
      await invoke(identity.handler, route, { userId: null, body: { email: USER_EMAIL } }),
    ).toMatchSnapshot();
  });

  test('400 입력 검증 실패', async () => {
    expect(
      await invoke(identity.handler, route, { userId: null, body: { email: 'not-an-email' } }),
    ).toMatchSnapshot();
  });

  test('404 가입하지 않은 이메일', async () => {
    cognitoMock
      .on(ForgotPasswordCommand)
      .rejects(awsError('UserNotFoundException', 'Username/client id combination not found.'));
    expect(
      await invoke(identity.handler, route, { userId: null, body: { email: USER_EMAIL } }),
    ).toMatchSnapshot();
  });
});

describe('POST /auth/forgot-password/verify', () => {
  const route = 'POST /auth/forgot-password/verify';
  const body = { email: USER_EMAIL, code: '123456', newPassword: 'new-password-1234' };

  test('200 정상', async () => {
    cognitoMock.on(ConfirmForgotPasswordCommand).resolves({});
    expect(await invoke(identity.handler, route, { userId: null, body })).toMatchSnapshot();
  });

  test('400 입력 검증 실패', async () => {
    expect(
      await invoke(identity.handler, route, { userId: null, body: { email: USER_EMAIL } }),
    ).toMatchSnapshot();
  });

  test('400 인증 코드 불일치', async () => {
    cognitoMock
      .on(ConfirmForgotPasswordCommand)
      .rejects(awsError('CodeMismatchException', 'Invalid verification code provided.'));
    expect(await invoke(identity.handler, route, { userId: null, body })).toMatchSnapshot();
  });
});

describe('POST /auth/logout', () => {
  const route = 'POST /auth/logout';

  test('200 정상', async () => {
    cognitoMock.on(GlobalSignOutCommand, { AccessToken: 'test-access-token' }).resolves({});
    expect(
      await invoke(identity.handler, route, { headers: { authorization: 'Bearer test-access-token' } }),
    ).toMatchSnapshot();
  });

  test('401 Authorization 헤더 없음', async () => {
    expect(await invoke(identity.handler, route)).toMatchSnapshot();
  });
});

describe('Auth 핸들러 공통', () => {
  test('404 핸들러에 없는 routeKey', async () => {
    expect(await invoke(identity.handler, 'POST /auth/unknown', { userId: null })).toMatchSnapshot();
  });
});

// ---------------------------------------------------------------------------
// Identity Lambda: 계정 (#52 이전 User Lambda)
// ---------------------------------------------------------------------------

describe('GET /user/profile', () => {
  const route = 'GET /user/profile';

  test('200 정상', async () => {
    ddbMock.on(GetCommand, userKey('USER_INFO_ITEM')).resolves({ Item: userInfoItem(USER_ID) });
    ddbMock
      .on(QueryCommand, {
        TableName: TABLES.USER_COURSE,
        ExpressionAttributeValues: { ':sk': 'SAVED#' },
      })
      .resolves({ Count: 2 });
    ddbMock
      .on(QueryCommand, {
        TableName: TABLES.USER_COURSE,
        ExpressionAttributeValues: { ':sk': 'RECENT#' },
      })
      .resolves({ Count: 5 });
    expect(await invoke(identity.handler, route)).toMatchSnapshot();
  });

  test('404 사용자 없음', async () => {
    ddbMock.on(GetCommand, userKey('USER_INFO_ITEM')).resolves({});
    expect(await invoke(identity.handler, route)).toMatchSnapshot();
  });

  test('401 인증 정보 없음', async () => {
    expect(await invoke(identity.handler, route, { userId: null })).toMatchSnapshot();
  });
});

describe('PATCH /user/settings', () => {
  const route = 'PATCH /user/settings';

  test('200 정상', async () => {
    ddbMock.on(UpdateCommand, userKey('USER_INFO_ITEM')).resolves({
      Attributes: {
        ...userInfoItem(USER_ID),
        nickname: '새닉네임',
        language: 'en',
        is_dark_mode_enabled: true,
        updated_at: '2026-12-01T03:00:00.000Z',
      },
    });
    expect(
      await invoke(identity.handler, route, {
        body: { nickname: '새닉네임', language: 'en', is_dark_mode_enabled: true },
      }),
    ).toMatchSnapshot();
  });

  test('400 바꿀 필드 없음', async () => {
    expect(await invoke(identity.handler, route, { body: {} })).toMatchSnapshot();
  });
});

// #60 · F6: 레거시 AUTH_DATA 비밀번호 행이 아니라 Cognito ChangePassword(사용자 access token)로 바꾼다.
// 200·400·401 스냅샷은 변경 전과 같아야 한다(CON-2).
describe('PATCH /user/password', () => {
  const route = 'PATCH /user/password';
  const ACCESS_TOKEN = 'test-access-token';
  const NEW_PASSWORD = 'new-password-1234';
  const withToken = (body) => ({ headers: { authorization: `Bearer ${ACCESS_TOKEN}` }, body });

  test('200 정상', async () => {
    cognitoMock.on(ChangePasswordCommand).resolves({});
    expect(
      await invoke(
        identity.handler,
        route,
        withToken({ currentPassword: CURRENT_PASSWORD, newPassword: NEW_PASSWORD }),
      ),
    ).toMatchSnapshot();
    expect(cognitoMock.commandCalls(ChangePasswordCommand).map((c) => c.args[0].input)).toEqual([
      {
        AccessToken: ACCESS_TOKEN,
        PreviousPassword: CURRENT_PASSWORD,
        ProposedPassword: NEW_PASSWORD,
      },
    ]);
    // 레거시 비밀번호 행은 더 이상 읽거나 쓰지 않는다.
    expect(ddbMock.calls()).toEqual([]);
  });

  test('400 필드 누락', async () => {
    expect(
      await invoke(identity.handler, route, withToken({ currentPassword: CURRENT_PASSWORD })),
    ).toMatchSnapshot();
    expect(cognitoMock.calls()).toEqual([]);
  });

  test('401 현재 비밀번호 불일치', async () => {
    cognitoMock
      .on(ChangePasswordCommand)
      .rejects(awsError('NotAuthorizedException', 'Incorrect username or password.'));
    expect(
      await invoke(
        identity.handler,
        route,
        withToken({ currentPassword: 'wrong-password', newPassword: NEW_PASSWORD }),
      ),
    ).toMatchSnapshot();
  });

  test('400 새 비밀번호 정책 위반(#60)', async () => {
    cognitoMock
      .on(ChangePasswordCommand)
      .rejects(
        awsError(
          'InvalidPasswordException',
          'Password did not conform with policy: Password not long enough',
        ),
      );
    expect(
      await invoke(
        identity.handler,
        route,
        withToken({ currentPassword: CURRENT_PASSWORD, newPassword: 'short' }),
      ),
    ).toMatchSnapshot();
  });

  test('401 Authorization 헤더 없음(#60)', async () => {
    expect(
      await invoke(identity.handler, route, {
        body: { currentPassword: CURRENT_PASSWORD, newPassword: NEW_PASSWORD },
      }),
    ).toMatchSnapshot();
    expect(cognitoMock.calls()).toEqual([]);
  });
});

describe('DELETE /user/withdraw', () => {
  const route = 'DELETE /user/withdraw';

  test('200 정상', async () => {
    // #49: 비활성화는 ReturnValues ALL_NEW라 실제 DynamoDB는 갱신된 행을 돌려준다.
    ddbMock.on(UpdateCommand, userKey('USER_INFO_ITEM')).resolves({
      Attributes: { ...userInfoItem(USER_ID), is_active: false, deleted_at: '2026-12-01T03:00:00.000Z' },
    });
    ddbMock
      .on(QueryCommand, { TableName: TABLES.AUTH_DATA })
      .resolves({ Items: [{ user_id: USER_ID, sort_key: 'TOKEN#test-token-1' }] });
    ddbMock.on(UpdateCommand, { TableName: TABLES.AUTH_DATA }).resolves({});
    // #59: 1단계 데이터 정리와 3단계 계정 차단
    ddbMock
      .on(QueryCommand, { TableName: TABLES.USER_COURSE })
      .resolves({ Items: [{ user_id: USER_ID, sort_key: 'STATS' }] });
    ddbMock.on(BatchWriteCommand).resolves({});
    cognitoMock.on(AdminDisableUserCommand).resolves({});
    cognitoMock.on(AdminUserGlobalSignOutCommand).resolves({});
    expect(await invoke(identity.handler, route)).toMatchSnapshot();
  });
});

describe('User 핸들러 공통', () => {
  test('404 핸들러에 없는 routeKey', async () => {
    expect(await invoke(identity.handler, 'GET /user/unknown')).toMatchSnapshot();
  });

  // GET /user/profile 401과 같은 응답을 /user 아래 모든 Route가 돌려주는지 확인한다.
  test('401 인증 정보 없음: User Lambda 13개 Route 모두 같은 응답', async () => {
    const { routes } = await loadSstConfig();
    const handlers = {
      IdentityFunction: identity.handler,
      UserActivityFunction: userActivity.handler,
    };
    const userRoutes = routes.filter((r) => r.routeKey.includes(' /user/'));
    expect(userRoutes).toHaveLength(13);

    const expected = await invoke(identity.handler, 'GET /user/profile', { userId: null });
    for (const { routeKey, functionName } of userRoutes) {
      const res = await invoke(handlers[functionName], routeKey, {
        userId: null,
        pathParameters: routeKey.includes('{courseId}') ? { courseId: 'seoultrail_1' } : undefined,
        body: routeKey.startsWith('GET') || routeKey.startsWith('DELETE') ? undefined : {},
      });
      expect({ routeKey, ...res }).toEqual({ routeKey, ...expected });
    }
    expect(ddbMock.calls()).toHaveLength(0);
  });
});
