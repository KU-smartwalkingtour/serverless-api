/**
 * #49. 테스트용 IdentityProvider. 사용자를 메모리에 두고 Cognito와 같은 사유로 실패한다.
 * failNext(method, error)로 다음 호출 한 번을 실패시킬 수 있다.
 */
const { REASONS, IdentityProviderError } = require('../../ports/IdentityProvider');

class InMemoryIdentityProvider {
  constructor({ newUserId = (email) => `sub-${email}` } = {}) {
    this.users = new Map();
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

  #tokens(user) {
    return {
      accessToken: `access-${user.userId}`,
      refreshToken: `refresh-${user.userId}`,
      idToken: `id-${user.userId}`,
      expiresIn: 3600,
    };
  }

  async signUp({ email, password, nickname }) {
    this.#maybeFail('signUp');
    if (this.users.has(email)) {
      throw new IdentityProviderError(REASONS.EMAIL_ALREADY_EXISTS, 'User already exists');
    }
    const user = { userId: this.newUserId(email), email, password, nickname, confirmed: false };
    this.users.set(email, user);
    return { userId: user.userId };
  }

  async confirmSignUp(email) {
    this.#maybeFail('confirmSignUp');
    this.#user(email).confirmed = true;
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
    if (!user.confirmed) {
      throw new IdentityProviderError(REASONS.USER_NOT_CONFIRMED, 'User is not confirmed.');
    }
    return this.#tokens(user);
  }

  async refresh(refreshToken) {
    this.#maybeFail('refresh');
    const user = [...this.users.values()].find((u) => `refresh-${u.userId}` === refreshToken);
    if (!user)
      throw new IdentityProviderError(REASONS.INVALID_CREDENTIALS, 'Invalid Refresh Token');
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
}

module.exports = { InMemoryIdentityProvider };
