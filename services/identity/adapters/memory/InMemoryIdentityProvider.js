/**
 * #49. 테스트용 IdentityProvider. 사용자를 메모리에 두고 Cognito와 같은 사유로 실패한다.
 * failNext(method, error)로 다음 호출 한 번을 실패시킬 수 있다.
 * #59: 비활성 계정은 Cognito처럼 로그인·토큰 재발급이 NotAuthorized(INVALID_CREDENTIALS)로 실패한다.
 * signOutEverywhere 뒤에는 그전에 발급한 refresh token을 거부한다.
 * #58: postConfirmation을 주면 Cognito 트리거처럼 가입 확인 직후 부른다. 트리거가 실패해도
 * Cognito처럼 계정은 확인된 채 남고(#70 실측), confirmSignUp은 실패한다.
 */
const { REASONS, IdentityProviderError } = require('../../ports/IdentityProvider');

class InMemoryIdentityProvider {
  constructor({ newUserId = (email) => `sub-${email}`, postConfirmation } = {}) {
    this.users = new Map();
    this.postConfirmation = postConfirmation;
    this.newUserId = newUserId;
    this.failures = new Map();
    this.signedOut = [];
    this.resetCodes = new Map();
  }

  failNext(method, error) {
    this.failures.set(method, error);
  }

  #maybeFail(method) {
    const error = this.failures.get(method);
    if (error) {
      this.failures.delete(method);
      throw error;
    }
  }

  #user(email) {
    const user = this.users.get(email);
    if (!user) throw new IdentityProviderError(REASONS.USER_NOT_FOUND, 'User does not exist.');
    return user;
  }

  #refreshTokenOf(user) {
    return user.session === 0 ? `refresh-${user.userId}` : `refresh-${user.userId}-${user.session}`;
  }

  #byUserId(userId) {
    return [...this.users.values()].find((u) => u.userId === userId);
  }

  #tokens(user) {
    return {
      accessToken: `access-${user.userId}`,
      refreshToken: this.#refreshTokenOf(user),
      idToken: `id-${user.userId}`,
      expiresIn: 3600,
    };
  }

  async signUp({ email, password, nickname }) {
    this.#maybeFail('signUp');
    if (this.users.has(email)) {
      throw new IdentityProviderError(REASONS.EMAIL_ALREADY_EXISTS, 'User already exists');
    }
    const user = {
      userId: this.newUserId(email),
      email,
      password,
      nickname,
      confirmed: false,
      enabled: true,
      session: 0,
    };
    this.users.set(email, user);
    return { userId: user.userId };
  }

  async confirmSignUp(email) {
    this.#maybeFail('confirmSignUp');
    const user = this.#user(email);
    user.confirmed = true;
    if (!this.postConfirmation) return;
    try {
      await this.postConfirmation({
        userId: user.userId,
        email: user.email,
        nickname: user.nickname || null,
      });
    } catch (err) {
      // Cognito UserLambdaValidationException처럼 포트 사유가 없는 오류다.
      throw new Error(`PostConfirmation failed with error ${err.message}.`, { cause: err });
    }
  }

  async authenticate({ email, password }) {
    this.#maybeFail('authenticate');
    const user = this.users.get(email);
    if (!user || user.password !== password) {
      throw new IdentityProviderError(
        REASONS.INVALID_CREDENTIALS,
        'Incorrect username or password.',
      );
    }
    if (!user.enabled) {
      throw new IdentityProviderError(REASONS.INVALID_CREDENTIALS, 'User is disabled.');
    }
    if (!user.confirmed) {
      throw new IdentityProviderError(REASONS.USER_NOT_CONFIRMED, 'User is not confirmed.');
    }
    return this.#tokens(user);
  }

  async refresh(refreshToken) {
    this.#maybeFail('refresh');
    const user = [...this.users.values()].find((u) => this.#refreshTokenOf(u) === refreshToken);
    if (!user || user.revoked?.has(refreshToken))
      throw new IdentityProviderError(REASONS.INVALID_CREDENTIALS, 'Invalid Refresh Token');
    if (!user.enabled)
      throw new IdentityProviderError(REASONS.INVALID_CREDENTIALS, 'User is disabled.');
    const { refreshToken: _rotated, ...tokens } = this.#tokens(user);
    return tokens;
  }

  async signOut(accessToken) {
    this.#maybeFail('signOut');
    this.signedOut.push(accessToken);
  }

  async sendPasswordResetCode(email) {
    this.#maybeFail('sendPasswordResetCode');
    this.#user(email);
    this.resetCodes.set(email, '123456');
  }

  async confirmPasswordReset({ email, code, newPassword }) {
    this.#maybeFail('confirmPasswordReset');
    const user = this.#user(email);
    if (this.resetCodes.get(email) !== code) {
      throw new IdentityProviderError(REASONS.CODE_MISMATCH, 'Invalid verification code provided.');
    }
    user.password = newPassword;
    this.resetCodes.delete(email);
  }

  /** #60: access token(`access-<userId>`)으로 사용자를 찾는다. 새 비밀번호는 8자 이상이어야 한다(User Pool 기본 정책). */
  async changePassword({ accessToken, currentPassword, newPassword }) {
    this.#maybeFail('changePassword');
    const user = [...this.users.values()].find((u) => `access-${u.userId}` === accessToken);
    if (!user || !user.enabled || user.password !== currentPassword) {
      throw new IdentityProviderError(
        REASONS.INVALID_CREDENTIALS,
        'Incorrect username or password.',
      );
    }
    if (typeof newPassword !== 'string' || newPassword.length < 8) {
      throw new IdentityProviderError(
        REASONS.INVALID_PASSWORD,
        'Password did not conform with policy: Password not long enough',
      );
    }
    user.password = newPassword;
  }

  async getUser(accessToken) {
    this.#maybeFail('getUser');
    const user = [...this.users.values()].find((u) => `access-${u.userId}` === accessToken);
    if (!user || !user.enabled) {
      throw new IdentityProviderError(REASONS.INVALID_CREDENTIALS, 'Invalid Access Token');
    }
    return { userId: user.userId, email: user.email, nickname: user.nickname || null };
  }

  async disableUser(userId) {
    this.#maybeFail('disableUser');
    const user = this.#byUserId(userId);
    if (user) user.enabled = false;
  }

  /** 지금까지 발급한 refresh token을 폐기한다. 다음 로그인은 새 refresh token을 받는다. */
  async signOutEverywhere(userId) {
    this.#maybeFail('signOutEverywhere');
    const user = this.#byUserId(userId);
    if (!user) return;
    user.revoked = new Set([...(user.revoked ?? []), this.#refreshTokenOf(user)]);
    user.session += 1;
  }
}

module.exports = { InMemoryIdentityProvider };
