/** #49 · P1 5절. AS-IS authService의 Cognito 호출을 IdentityProvider 포트로 옮겼다. 요청 모양은 그대로다. */
const {
  SignUpCommand,
  InitiateAuthCommand,
  GlobalSignOutCommand,
  ForgotPasswordCommand,
  ConfirmForgotPasswordCommand,
  AdminConfirmSignUpCommand,
  AdminUpdateUserAttributesCommand,
  AdminDisableUserCommand,
  AdminUserGlobalSignOutCommand,
  ChangePasswordCommand,
  GetUserCommand,
} = require('@aws-sdk/client-cognito-identity-provider');
const { REASONS, IdentityProviderError } = require('../../ports/IdentityProvider');

/** Cognito 예외 이름 → 포트 오류 사유. AS-IS handleCognitoError의 분기와 같다. */
const REASON_BY_EXCEPTION = Object.freeze({
  UsernameExistsException: REASONS.EMAIL_ALREADY_EXISTS,
  UserNotFoundException: REASONS.USER_NOT_FOUND,
  NotAuthorizedException: REASONS.INVALID_CREDENTIALS,
  CodeMismatchException: REASONS.CODE_MISMATCH,
  ExpiredCodeException: REASONS.CODE_EXPIRED,
  LimitExceededException: REASONS.RATE_LIMITED,
  InvalidParameterException: REASONS.INVALID_PARAMETER,
  UserNotConfirmedException: REASONS.USER_NOT_CONFIRMED,
  // #60: 새 비밀번호가 User Pool 정책에 맞지 않음. 비밀번호 변경만 400으로 바꾸고,
  // 다른 유스케이스는 toServerError의 기본 분기라 기존처럼 500이다.
  InvalidPasswordException: REASONS.INVALID_PASSWORD,
});

const translate = (err) => {
  const reason = REASON_BY_EXCEPTION[err?.name];
  return reason ? new IdentityProviderError(reason, err.message, { cause: err }) : err;
};

const tokensOf = (result) => ({
  accessToken: result.AccessToken,
  refreshToken: result.RefreshToken,
  idToken: result.IdToken,
  expiresIn: result.ExpiresIn,
});

class CognitoIdentityProvider {
  constructor({ client, clientId, userPoolId }) {
    this.client = client;
    this.clientId = clientId;
    this.userPoolId = userPoolId;
  }

  async #send(command) {
    try {
      return await this.client.send(command);
    } catch (err) {
      throw translate(err);
    }
  }

  async signUp({ email, password, nickname }) {
    const response = await this.#send(
      new SignUpCommand({
        ClientId: this.clientId,
        Username: email,
        Password: password,
        UserAttributes: [
          { Name: 'email', Value: email },
          { Name: 'nickname', Value: nickname || '' },
        ],
      }),
    );
    return { userId: response.UserSub };
  }

  async confirmSignUp(email) {
    await this.#send(
      new AdminConfirmSignUpCommand({ UserPoolId: this.userPoolId, Username: email }),
    );
    await this.#send(
      new AdminUpdateUserAttributesCommand({
        UserPoolId: this.userPoolId,
        Username: email,
        UserAttributes: [{ Name: 'email_verified', Value: 'true' }],
      }),
    );
  }

  async authenticate({ email, password }) {
    const response = await this.#send(
      new InitiateAuthCommand({
        AuthFlow: 'USER_PASSWORD_AUTH',
        ClientId: this.clientId,
        AuthParameters: { USERNAME: email, PASSWORD: password },
      }),
    );
    return tokensOf(response.AuthenticationResult);
  }

  async refresh(refreshToken) {
    const response = await this.#send(
      new InitiateAuthCommand({
        AuthFlow: 'REFRESH_TOKEN_AUTH',
        ClientId: this.clientId,
        AuthParameters: { REFRESH_TOKEN: refreshToken },
      }),
    );
    return tokensOf(response.AuthenticationResult);
  }

  async signOut(accessToken) {
    await this.#send(new GlobalSignOutCommand({ AccessToken: accessToken }));
  }

  async sendPasswordResetCode(email) {
    await this.#send(new ForgotPasswordCommand({ ClientId: this.clientId, Username: email }));
  }

  async confirmPasswordReset({ email, code, newPassword }) {
    await this.#send(
      new ConfirmForgotPasswordCommand({
        ClientId: this.clientId,
        Username: email,
        ConfirmationCode: code,
        Password: newPassword,
      }),
    );
  }

  /**
   * #59 · D12. Username에 sub(userId)를 넣는다. 이 풀은 email을 username 속성으로 쓰므로 실제 username이 sub다.
   * AdminDisableUser는 이미 비활성인 계정에도 성공한다. 계정이 없으면 막을 것이 없으므로 성공으로 본다.
   */
  async disableUser(userId) {
    await this.#ignoreMissingUser(
      new AdminDisableUserCommand({ UserPoolId: this.userPoolId, Username: userId }),
    );
  }

  async signOutEverywhere(userId) {
    await this.#ignoreMissingUser(
      new AdminUserGlobalSignOutCommand({ UserPoolId: this.userPoolId, Username: userId }),
    );
  }

  /** #60: Cognito ChangePassword. 사용자 access token으로 부르는 공개 API라 IAM 권한이 필요 없다. */
  async changePassword({ accessToken, currentPassword, newPassword }) {
    await this.#send(
      new ChangePasswordCommand({
        AccessToken: accessToken,
        PreviousPassword: currentPassword,
        ProposedPassword: newPassword,
      }),
    );
  }

  /** #58 · D11: Cognito GetUser. 사용자 access token으로 부르는 공개 API라 IAM 권한이 필요 없다. */
  async getUser(accessToken) {
    const response = await this.#send(new GetUserCommand({ AccessToken: accessToken }));
    const attributes = Object.fromEntries(
      (response.UserAttributes ?? []).map(({ Name, Value }) => [Name, Value]),
    );
    return {
      userId: attributes.sub ?? response.Username,
      email: attributes.email,
      nickname: attributes.nickname || null,
    };
  }

  async #ignoreMissingUser(command) {
    try {
      await this.#send(command);
    } catch (err) {
      if (err instanceof IdentityProviderError && err.reason === REASONS.USER_NOT_FOUND) return;
      throw err;
    }
  }
}

module.exports = { CognitoIdentityProvider, REASON_BY_EXCEPTION };
