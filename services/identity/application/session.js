/**
 * #49 · P1 5절. 로그인·토큰 갱신·로그아웃.
 * 의존: IdentityProvider(authenticate, refresh, signOut, disableUser, signOutEverywhere),
 *       UserProfileStore(findByEmail, isWithdrawn).
 *
 * #59 · D12 로그인 보정: 공급자 로그인이 성공했는데 프로필이 탈퇴 상태면 탈퇴 3단계(계정 차단)가 끝나지 않은 것이다.
 * 계정 차단을 다시 실행하고, 방금 발급된 토큰은 돌려주지 않고 로그인을 거부한다.
 * 거부 응답은 차단이 끝난 계정의 로그인 실패(Cognito NotAuthorized)와 같다.
 */
const { logger } = require('../../../src/utils/logger');
const { ServerError, ERROR_CODES } = require('../../../src/utils/error');
const { blockAccount } = require('./withdraw');
const { loginSchema, refreshTokenSchema } = require('../../../src/utils/validation');
const { requireValid, withIdentityErrors } = require('./identityErrors');

const makeLogin =
  ({ identityProvider, userProfileStore }) =>
  async (body) => {
    requireValid(loginSchema, body);
    const { email, password } = body;
    return withIdentityErrors(async () => {
      const tokens = await identityProvider.authenticate({ email, password });
      // 프로필 동기화가 늦으면 이메일만 돌려준다(기존 동작).
      const account = await userProfileStore.findByEmail(email);
      if (account && (await userProfileStore.isWithdrawn(account.id))) {
        logger.warn('Login by withdrawn user: re-running account block', { userId: account.id });
        await blockAccount(identityProvider, account.id);
        throw new ServerError(ERROR_CODES.INVALID_CREDENTIALS, 401, {
          message: '아이디 또는 비밀번호가 잘못되었습니다.',
        });
      }
      logger.info('User logged in via Cognito', { email });
      return {
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken,
        idToken: tokens.idToken,
        expiresIn: tokens.expiresIn,
        user: account ?? { email },
      };
    });
  };

const makeRefreshToken =
  ({ identityProvider }) =>
  async (body) => {
    requireValid(refreshTokenSchema, body);
    return withIdentityErrors(async () => {
      const tokens = await identityProvider.refresh(body.refreshToken);
      logger.info('Token refreshed via Cognito');
      return {
        accessToken: tokens.accessToken,
        idToken: tokens.idToken,
        expiresIn: tokens.expiresIn,
        // 공급자가 새 갱신 토큰을 주지 않으면 응답에서 빠진다.
        refreshToken: tokens.refreshToken || undefined,
      };
    });
  };

/** 공급자 로그아웃이 실패해도(만료된 토큰 등) 클라이언트 입장에서는 로그아웃으로 본다. */
const makeLogout =
  ({ identityProvider }) =>
  async (accessToken) => {
    if (!accessToken) return { message: '로그아웃 되었습니다. (클라이언트 토큰 삭제 필요)' };
    try {
      await identityProvider.signOut(accessToken);
      logger.info('User globally signed out from Cognito');
      return { message: '로그아웃이 성공적으로 완료되었습니다.' };
    } catch (err) {
      logger.warn('Logout failed (token might be invalid)', { error: err.message });
      return { message: '로그아웃 되었습니다.' };
    }
  };

module.exports = { makeLogin, makeRefreshToken, makeLogout };
