/**
 * #65 품질 시나리오용 가짜 Cognito User Pool. aws-sdk-client-mock 위에서 계정 상태를 기억한다.
 *
 * - SignUp → 미확인 계정. AdminConfirmSignUp → 확인한 뒤 Post-Confirmation 트리거(postConfirmation)를 부른다.
 *   트리거가 실패해도 계정은 확인된 채 남고 UserLambdaValidationException을 던진다(#70 dev 실측과 같다).
 * - InitiateAuth(USER_PASSWORD_AUTH·REFRESH_TOKEN_AUTH): 비활성 계정은 NotAuthorizedException("User is disabled.").
 *   AdminUserGlobalSignOut 뒤의 refresh token은 NotAuthorizedException("Refresh Token has been revoked").
 * - GetUser(access token) → sub·email·nickname. AdminDisableUser·AdminUserGlobalSignOut은 sub(Username)로 찾는다.
 * - failNext(commandName, error): 그 명령 한 번을 상태 변경 없이 실패시킨다(탈퇴 3단계 실패 주입).
 *
 * 실제 Cognito의 토큰 형식·만료·비밀번호 정책은 흉내 내지 않는다. 그 동작은 dev 실측(#70)과 어댑터 테스트가 본다.
 */
const { mockClient } = require('aws-sdk-client-mock');
const {
  CognitoIdentityProviderClient,
  SignUpCommand,
  AdminConfirmSignUpCommand,
  AdminUpdateUserAttributesCommand,
  AdminDisableUserCommand,
  AdminUserGlobalSignOutCommand,
  InitiateAuthCommand,
  GetUserCommand,
} = require('@aws-sdk/client-cognito-identity-provider');

const cognitoError = (name, message) => Object.assign(new Error(message), { name });

function createFakeCognito({ postConfirmation }) {
  const mock = mockClient(CognitoIdentityProviderClient);
  const users = new Map(); // email → { sub, email, nickname, password, confirmed, enabled, refreshEpoch }
  const pendingFailures = [];
  let nextSub = 1;
  const calls = [];

  const bySub = (sub) => [...users.values()].find((u) => u.sub === sub);
  const tokensOf = (user) => ({
    AccessToken: `access:${user.sub}:${user.refreshEpoch}`,
    RefreshToken: `refresh:${user.sub}:${user.refreshEpoch}`,
    IdToken: `id:${user.sub}`,
    ExpiresIn: 900,
    TokenType: 'Bearer',
  });
  const userOfToken = (token, kind) => {
    const [prefix, sub, epoch] = String(token).split(':');
    const user = prefix === kind ? bySub(sub) : undefined;
    return user && Number(epoch) === user.refreshEpoch ? user : undefined;
  };

  const handle = (name, fn) => async (input) => {
    calls.push(name);
    await Promise.resolve();
    const index = pendingFailures.findIndex((f) => f.name === name);
    if (index !== -1) throw pendingFailures.splice(index, 1)[0].error;
    return fn(input);
  };

  mock.onAnyCommand().rejects(new Error('가짜 Cognito가 지원하지 않는 명령'));

  mock.on(SignUpCommand).callsFake(
    handle('SignUp', ({ Username, Password, UserAttributes = [] }) => {
      if (users.has(Username)) throw cognitoError('UsernameExistsException', 'User already exists');
      const attr = Object.fromEntries(UserAttributes.map(({ Name, Value }) => [Name, Value]));
      const sub = `00000000-0000-4000-8000-${String(nextSub++).padStart(12, '0')}`;
      users.set(Username, {
        sub,
        email: Username,
        nickname: attr.nickname,
        password: Password,
        confirmed: false,
        enabled: true,
        refreshEpoch: 0,
      });
      return { UserSub: sub, UserConfirmed: false };
    }),
  );

  mock.on(AdminConfirmSignUpCommand).callsFake(
    handle('AdminConfirmSignUp', async ({ Username }) => {
      const user = users.get(Username);
      if (!user) throw cognitoError('UserNotFoundException', 'User does not exist.');
      user.confirmed = true;
      try {
        await postConfirmation({
          triggerSource: 'PostConfirmation_ConfirmSignUp',
          userName: user.sub,
          request: {
            userAttributes: { sub: user.sub, email: user.email, nickname: user.nickname },
          },
          response: {},
        });
      } catch (err) {
        throw cognitoError(
          'UserLambdaValidationException',
          `PostConfirmation failed with error ${err.message}.`,
        );
      }
      return {};
    }),
  );

  mock
    .on(AdminUpdateUserAttributesCommand)
    .callsFake(handle('AdminUpdateUserAttributes', () => ({})));

  mock.on(InitiateAuthCommand).callsFake(
    handle('InitiateAuth', ({ AuthFlow, AuthParameters }) => {
      let user;
      if (AuthFlow === 'USER_PASSWORD_AUTH') {
        user = users.get(AuthParameters.USERNAME);
        if (!user || user.password !== AuthParameters.PASSWORD)
          throw cognitoError('NotAuthorizedException', 'Incorrect username or password.');
      } else if (AuthFlow === 'REFRESH_TOKEN_AUTH') {
        user = userOfToken(AuthParameters.REFRESH_TOKEN, 'refresh');
        if (!user) throw cognitoError('NotAuthorizedException', 'Refresh Token has been revoked');
      } else {
        throw new Error(`가짜 Cognito가 지원하지 않는 AuthFlow: ${AuthFlow}`);
      }
      if (!user.enabled) throw cognitoError('NotAuthorizedException', 'User is disabled.');
      if (!user.confirmed)
        throw cognitoError('UserNotConfirmedException', 'User is not confirmed.');
      return { AuthenticationResult: tokensOf(user) };
    }),
  );

  mock.on(GetUserCommand).callsFake(
    handle('GetUser', ({ AccessToken }) => {
      const user = userOfToken(AccessToken, 'access');
      if (!user || !user.enabled)
        throw cognitoError('NotAuthorizedException', 'Access Token has been revoked');
      return {
        Username: user.sub,
        UserAttributes: [
          { Name: 'sub', Value: user.sub },
          { Name: 'email', Value: user.email },
          ...(user.nickname ? [{ Name: 'nickname', Value: user.nickname }] : []),
        ],
      };
    }),
  );

  mock.on(AdminDisableUserCommand).callsFake(
    handle('AdminDisableUser', ({ Username }) => {
      const user = bySub(Username);
      if (user) user.enabled = false;
      return {};
    }),
  );

  mock.on(AdminUserGlobalSignOutCommand).callsFake(
    handle('AdminUserGlobalSignOut', ({ Username }) => {
      const user = bySub(Username);
      if (user) user.refreshEpoch += 1; // 이전 refresh·access token을 모두 무효로 만든다
      return {};
    }),
  );

  return {
    mock,
    calls,
    user: (email) => {
      const u = users.get(email);
      return u && { sub: u.sub, confirmed: u.confirmed, enabled: u.enabled };
    },
    failNext: (name, error) => pendingFailures.push({ name, error }),
    restore: () => mock.restore(),
  };
}

module.exports = { createFakeCognito, cognitoError };
