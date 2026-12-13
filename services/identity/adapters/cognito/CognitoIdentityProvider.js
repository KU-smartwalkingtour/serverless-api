/** #49 · P1 5절. AS-IS authService의 Cognito 호출을 IdentityProvider 포트로 옮겼다. 요청 모양은 그대로다. */
const {
  SignUpCommand,
  InitiateAuthCommand,
  GlobalSignOutCommand,
  ForgotPasswordCommand,
  ConfirmForgotPasswordCommand,
  AdminConfirmSignUpCommand,
  AdminUpdateUserAttributesCommand,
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
}

module.exports = { CognitoIdentityProvider, REASON_BY_EXCEPTION };
