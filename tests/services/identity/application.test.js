/**
 * #49 · QR1.3. identity 유스케이스를 메모리 어댑터로 검사한다(AWS 없음).
 * 가입, 로그인, 토큰 갱신·로그아웃, 비밀번호 재설정, 설정 변경, 비밀번호 변경, 탈퇴.
 */
const {
  InMemoryUserProfileStore,
} = require('data-access/adapters/memory/InMemoryUserProfileStore');
const { InMemoryAuthTokenStore } = require('data-access/adapters/memory/InMemoryAuthTokenStore');
const { InMemoryUserCourseStore } = require('data-access/adapters/memory/InMemoryUserCourseStore');
const { assertImplements } = require('data-access/ports');
const {
  InMemoryIdentityProvider,
} = require('../../../services/identity/adapters/memory/InMemoryIdentityProvider');
const {
  CognitoIdentityProvider,
  REASON_BY_EXCEPTION,
} = require('../../../services/identity/adapters/cognito/CognitoIdentityProvider');
const {
  METHODS: IDENTITY_PROVIDER_METHODS,
  REASONS,
  IdentityProviderError,
} = require('../../../services/identity/ports/IdentityProvider');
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
const { makeUpdateSettings } = require('../../../services/identity/application/updateSettings');
const { makeChangePassword } = require('../../../services/identity/application/changePassword');
const { makeWithdraw } = require('../../../services/identity/application/withdraw');
const { makeGetProfile } = require('../../../services/identity/application/getProfile');
const { toServerError } = require('../../../services/identity/application/identityErrors');
const {
  makeCreateProfileOnConfirmation,
} = require('../../../services/identity-post-confirmation/application/createProfileOnConfirmation');
const { ERROR_CODES } = require('../../../src/utils/error');

const NOW = '2026-12-01T03:00:00.000Z';
const injected = () => new Error('주입한 실패');
/** 다음 한 번의 method 호출을 실패시킨다(#59 실패 주입). */
const failOnce = (target, method) =>
  jest.spyOn(target, method).mockImplementationOnce(async () => {
    throw injected();
  });
const now = () => NOW;
const EMAIL = 'walker@example.com';
const PASSWORD = 'password-1234';

/**
 * #58: 메모리 공급자는 Cognito처럼 가입 확인 직후 Post-Confirmation 트리거(실제 트리거 유스케이스)를 부른다.
 * 가입 API는 프로필을 만들지 않고, 트리거가 만든다.
 */
const setup = () => {
  const userProfileStore = new InMemoryUserProfileStore();
  const identityProvider = new InMemoryIdentityProvider({
    postConfirmation: (identity) =>
      makeCreateProfileOnConfirmation({ userProfileStore, now })(identity),
  });
  return { identityProvider, userProfileStore };
};

const registered = async () => {
  const deps = setup();
  const result = await makeRegister({ ...deps, now })({
    email: EMAIL,
    password: PASSWORD,
    nickname: '산책러',
  });
  return { ...deps, userId: result.user.id };
};

test('두 IdentityProvider 구현은 포트 메서드를 모두 제공한다', () => {
  for (const impl of [new InMemoryIdentityProvider(), new CognitoIdentityProvider({})]) {
    const missing = IDENTITY_PROVIDER_METHODS.filter((m) => typeof impl[m] !== 'function');
    expect(missing).toEqual([]);
  }
  // Cognito 예외 이름은 모두 포트의 사유로 바뀐다.
  expect(Object.values(REASON_BY_EXCEPTION).sort()).toEqual(Object.values(REASONS).sort());
});

describe('가입', () => {
  test('공급자 가입·확인 뒤 가입 확인 트리거가 기본 설정의 프로필을 만들고 기존 응답을 준다 (#58)', async () => {
    const { identityProvider, userProfileStore, userId } = await registered();
    expect(userId).toBe(`sub-${EMAIL}`);
    expect(identityProvider.users.get(EMAIL).confirmed).toBe(true);
    await expect(userProfileStore.get(userId)).resolves.toEqual({
      email: EMAIL,
      nickname: '산책러',
      language: 'ko',
      distance_unit: 'km',
      is_dark_mode_enabled: false,
      allow_location_storage: false,
    });
  });

  test('자동 확인이 실패해도 가입은 계속한다(기존 동작). 확인 전이라 트리거도 프로필도 없다 (#58)', async () => {
    const deps = setup();
    deps.identityProvider.failNext('confirmSignUp', new Error('관리자 확인 실패'));
    await expect(
      makeRegister({ ...deps, now })({ email: EMAIL, password: PASSWORD }),
    ).resolves.toMatchObject({ message: '회원가입이 완료되었습니다.', userConfirmed: true });
    await expect(deps.userProfileStore.get(`sub-${EMAIL}`)).resolves.toBeNull();
  });

  test('가입 API는 프로필을 직접 만들지 않는다: 프로필 생성은 트리거 한 곳이다 (#58)', async () => {
    const identityProvider = new InMemoryIdentityProvider();
    const userProfileStore = new InMemoryUserProfileStore();
    const create = jest.spyOn(userProfileStore, 'create');
    await makeRegister({ identityProvider, userProfileStore, now })({
      email: EMAIL,
      password: PASSWORD,
    });
    expect(create).not.toHaveBeenCalled();
    await expect(userProfileStore.get(`sub-${EMAIL}`)).resolves.toBeNull();
  });

  test('이미 가입한 이메일은 409이고 기존 프로필 설정을 덮어쓰지 않는다', async () => {
    const { identityProvider, userProfileStore, userId } = await registered();
    await userProfileStore.update({ userId, changes: { language: 'en' }, at: NOW });
    await expect(
      makeRegister({ identityProvider, userProfileStore, now })({
        email: EMAIL,
        password: PASSWORD,
      }),
    ).rejects.toMatchObject({ code: ERROR_CODES.EMAIL_ALREADY_EXISTS, statusCode: 409 });
    await expect(userProfileStore.get(userId)).resolves.toMatchObject({ language: 'en' });
  });

  test('입력 검증 실패는 공급자를 부르지 않는다', async () => {
    const deps = setup();
    deps.identityProvider.signUp = jest.fn();
    await expect(
      makeRegister({ ...deps, now })({ email: 'not-an-email', password: 'short' }),
    ).rejects.toMatchObject({ code: ERROR_CODES.VALIDATION_FAILED, statusCode: 400 });
    expect(deps.identityProvider.signUp).not.toHaveBeenCalled();
  });
});

describe('로그인과 토큰', () => {
  test('로그인은 토큰과 프로필 계정을 돌려주고, 프로필이 없으면 보정 경로로 만든다 (#58)', async () => {
    const { identityProvider, userProfileStore, userId } = await registered();
    const login = makeLogin({ identityProvider, userProfileStore });
    await expect(login({ email: EMAIL, password: PASSWORD })).resolves.toEqual({
      accessToken: `access-${userId}`,
      refreshToken: `refresh-${userId}`,
      idToken: `id-${userId}`,
      expiresIn: 3600,
      user: { id: userId, email: EMAIL, nickname: '산책러' },
    });
    const emptyStore = new InMemoryUserProfileStore();
    const bare = makeLogin({ identityProvider, userProfileStore: emptyStore, now });
    await expect(bare({ email: EMAIL, password: PASSWORD })).resolves.toMatchObject({
      user: { id: userId, email: EMAIL, nickname: '산책러' },
    });
    await expect(emptyStore.get(userId)).resolves.toMatchObject({ email: EMAIL });
  });

  test('보정이 실패해도 로그인은 막지 않고 기존처럼 이메일만 준다 (#58)', async () => {
    const { identityProvider, userId } = await registered();
    identityProvider.failNext('getUser', new Error('Cognito 일시 오류'));
    const login = makeLogin({ identityProvider, userProfileStore: new InMemoryUserProfileStore() });
    const result = await login({ email: EMAIL, password: PASSWORD });
    expect(result.accessToken).toBe(`access-${userId}`);
    expect(result.user).toEqual({ email: EMAIL });
  });

  test('잘못된 비밀번호는 401과 기존 안내 문구', async () => {
    const { identityProvider, userProfileStore } = await registered();
    await expect(
      makeLogin({ identityProvider, userProfileStore })({ email: EMAIL, password: 'wrong' }),
    ).rejects.toMatchObject({
      code: ERROR_CODES.INVALID_CREDENTIALS,
      statusCode: 401,
      details: { message: '아이디 또는 비밀번호가 잘못되었습니다.' },
    });
  });

  test('토큰 갱신은 새 갱신 토큰이 없으면 응답에서 뺀다', async () => {
    const { identityProvider, userId } = await registered();
    const result = await makeRefreshToken({ identityProvider })({
      refreshToken: `refresh-${userId}`,
    });
    expect(result).toEqual({
      accessToken: `access-${userId}`,
      idToken: `id-${userId}`,
      expiresIn: 3600,
      refreshToken: undefined,
    });
    expect(JSON.parse(JSON.stringify(result))).not.toHaveProperty('refreshToken');
  });

  test('로그아웃은 공급자 실패도 로그아웃으로 본다', async () => {
    const { identityProvider } = await registered();
    const logout = makeLogout({ identityProvider });
    await expect(logout('token-1')).resolves.toEqual({
      message: '로그아웃이 성공적으로 완료되었습니다.',
    });
    expect(identityProvider.signedOut).toEqual(['token-1']);
    identityProvider.failNext('signOut', new Error('expired'));
    await expect(logout('token-2')).resolves.toEqual({ message: '로그아웃 되었습니다.' });
  });

  test('비밀번호 재설정: 코드 전송 뒤 같은 코드로만 바꾼다', async () => {
    const { identityProvider } = await registered();
    await expect(makeSendPasswordReset({ identityProvider })({ email: EMAIL })).resolves.toEqual({
      message: '해당 이메일로 비밀번호 재설정 코드가 전송되었습니다.',
    });
    const confirm = makeConfirmPasswordReset({ identityProvider });
    await expect(
      confirm({ email: EMAIL, code: '000000', newPassword: 'new-password-1' }),
    ).rejects.toMatchObject({ code: ERROR_CODES.INVALID_VERIFICATION_CODE, statusCode: 400 });
    await expect(
      confirm({ email: EMAIL, code: '123456', newPassword: 'new-password-1' }),
    ).resolves.toEqual({ message: '비밀번호가 성공적으로 재설정되었습니다.' });
    await expect(
      makeSendPasswordReset({ identityProvider })({ email: 'nobody@example.com' }),
    ).rejects.toMatchObject({ code: ERROR_CODES.USER_NOT_FOUND, statusCode: 404 });
  });

  test.each([
    [
      REASONS.CODE_EXPIRED,
      ERROR_CODES.INVALID_VERIFICATION_CODE,
      400,
      { message: '인증 코드가 만료되었습니다.' },
    ],
    [REASONS.RATE_LIMITED, ERROR_CODES.RATE_LIMIT_EXCEEDED, 429, {}],
    [REASONS.INVALID_PARAMETER, ERROR_CODES.VALIDATION_FAILED, 400, { message: 'raw' }],
    [
      REASONS.USER_NOT_CONFIRMED,
      ERROR_CODES.UNAUTHORIZED,
      401,
      { message: '이메일 인증이 완료되지 않았습니다.' },
    ],
    // #60: 새 사유지만 가입·재설정에서는 매핑 전과 같은 500이다. 400은 비밀번호 변경만 준다.
    [REASONS.INVALID_PASSWORD, ERROR_CODES.UNEXPECTED_ERROR, 500, { originalError: 'raw' }],
  ])('공급자 오류 %s는 기존 응답 %s(%i)로 바꾼다', (reason, code, statusCode, details) => {
    expect(toServerError(new IdentityProviderError(reason, 'raw'))).toMatchObject({
      code,
      statusCode,
      details,
    });
  });

  test('공급자 밖의 오류는 500 UNEXPECTED_ERROR와 originalError로 바꾼다', () => {
    expect(toServerError(new Error('저장 실패'))).toMatchObject({
      code: ERROR_CODES.UNEXPECTED_ERROR,
      statusCode: 500,
      details: { originalError: '저장 실패' },
    });
  });
});

describe('프로필 설정', () => {
  test('허용된 필드만 바꾸고 나머지 요청 필드는 무시한다', async () => {
    const { userProfileStore, userId } = await registered();
    const update = makeUpdateSettings({ userProfileStore, now });
    await expect(
      update(userId, {
        language: 'en',
        is_dark_mode_enabled: true,
        email: 'x@y.z',
        is_active: false,
      }),
    ).resolves.toEqual({
      nickname: '산책러',
      language: 'en',
      distance_unit: 'km',
      is_dark_mode_enabled: true,
      allow_location_storage: false,
    });
    await expect(userProfileStore.get(userId)).resolves.toMatchObject({ email: EMAIL });
  });

  test('바꿀 필드가 없으면 400 NO_FIELDS_TO_UPDATE', async () => {
    const { userProfileStore, userId } = await registered();
    await expect(
      makeUpdateSettings({ userProfileStore, now })(userId, { email: 'x@y.z' }),
    ).rejects.toMatchObject({ code: ERROR_CODES.NO_FIELDS_TO_UPDATE, statusCode: 400 });
  });

  test('없는 사용자는 행을 새로 만들지 않고 실패한다', async () => {
    const userProfileStore = new InMemoryUserProfileStore();
    await expect(
      makeUpdateSettings({ userProfileStore, now })('ghost', { language: 'en' }),
    ).rejects.toMatchObject({ name: 'NotFoundError' });
    await expect(userProfileStore.get('ghost')).resolves.toBeNull();
  });
});

describe('비밀번호 변경 (#60 · F6: Cognito ChangePassword)', () => {
  const NEXT = 'next-password-5678';
  const changed = async () => {
    const deps = await registered();
    const change = makeChangePassword({ identityProvider: deps.identityProvider });
    return { ...deps, change, accessToken: `access-${deps.userId}` };
  };
  const loginWith = ({ identityProvider, userProfileStore }, password) =>
    makeLogin({ identityProvider, userProfileStore })({ email: EMAIL, password });

  test('변경 뒤에는 새 비밀번호로만 로그인된다 (완료 조건)', async () => {
    const deps = await changed();
    await expect(
      deps.change(
        { userId: deps.userId, accessToken: deps.accessToken },
        { currentPassword: PASSWORD, newPassword: NEXT },
      ),
    ).resolves.toEqual({ message: '비밀번호가 성공적으로 변경되었습니다.' });

    await expect(loginWith(deps, NEXT)).resolves.toMatchObject({ user: { id: deps.userId } });
    await expect(loginWith(deps, PASSWORD)).rejects.toMatchObject({
      code: ERROR_CODES.INVALID_CREDENTIALS,
      statusCode: 401,
    });
  });

  test('공급자에는 요청의 access token과 두 비밀번호를 그대로 넘긴다', async () => {
    const deps = await changed();
    const spy = jest.spyOn(deps.identityProvider, 'changePassword');
    await deps.change(
      { userId: deps.userId, accessToken: deps.accessToken },
      { currentPassword: PASSWORD, newPassword: NEXT },
    );
    expect(spy).toHaveBeenCalledWith({
      accessToken: deps.accessToken,
      currentPassword: PASSWORD,
      newPassword: NEXT,
    });
  });

  test.each([
    ['필드 누락', 'token', { currentPassword: PASSWORD }, ERROR_CODES.VALIDATION_FAILED, 400, {}],
    [
      '토큰 없음',
      null,
      { currentPassword: PASSWORD, newPassword: NEXT },
      ERROR_CODES.UNAUTHORIZED,
      401,
      { message: '토큰이 필요합니다.' },
    ],
    [
      '현재 비밀번호 불일치 (기존 응답처럼 details 없음)',
      'token',
      { currentPassword: 'wrong-password', newPassword: NEXT },
      ERROR_CODES.INVALID_CREDENTIALS,
      401,
      {},
    ],
    [
      '새 비밀번호 정책 위반',
      'token',
      { currentPassword: PASSWORD, newPassword: 'short' },
      ERROR_CODES.VALIDATION_FAILED,
      400,
      { message: 'Password did not conform with policy: Password not long enough' },
    ],
  ])('%s → %s %s', async (_case, token, body, code, statusCode, details) => {
    const deps = await changed();
    const accessToken = token && deps.accessToken;
    const error = await deps.change({ userId: deps.userId, accessToken }, body).catch((err) => err);
    expect(error).toMatchObject({ code, statusCode });
    expect(error.details).toEqual(details);
    // 실패하면 비밀번호는 그대로다.
    await expect(loginWith(deps, PASSWORD)).resolves.toMatchObject({ user: { id: deps.userId } });
  });

  test('필드 누락과 토큰 없음은 공급자를 부르지 않는다', async () => {
    const deps = await changed();
    const spy = jest.spyOn(deps.identityProvider, 'changePassword');
    await expect(
      deps.change({ userId: deps.userId, accessToken: null }, { currentPassword: PASSWORD }),
    ).rejects.toMatchObject({ statusCode: 400 });
    await expect(
      deps.change(
        { userId: deps.userId, accessToken: null },
        { currentPassword: PASSWORD, newPassword: NEXT },
      ),
    ).rejects.toMatchObject({ statusCode: 401 });
    expect(spy).not.toHaveBeenCalled();
  });

  test('요청 과다와 알 수 없는 공급자 오류는 기존 매핑(429, 500)을 따른다', async () => {
    const deps = await changed();
    const call = () =>
      deps.change(
        { userId: deps.userId, accessToken: deps.accessToken },
        { currentPassword: PASSWORD, newPassword: NEXT },
      );
    jest
      .spyOn(deps.identityProvider, 'changePassword')
      .mockRejectedValueOnce(new IdentityProviderError(REASONS.RATE_LIMITED, 'slow down'))
      .mockRejectedValueOnce(new Error('boom'));
    await expect(call()).rejects.toMatchObject({
      code: ERROR_CODES.RATE_LIMIT_EXCEEDED,
      statusCode: 429,
    });
    await expect(call()).rejects.toMatchObject({
      code: ERROR_CODES.UNEXPECTED_ERROR,
      statusCode: 500,
    });
  });

  test('탈퇴로 비활성화된 계정은 비밀번호를 바꿀 수 없다', async () => {
    const deps = await changed();
    await deps.identityProvider.disableUser(deps.userId);
    await expect(
      deps.change(
        { userId: deps.userId, accessToken: deps.accessToken },
        { currentPassword: PASSWORD, newPassword: NEXT },
      ),
    ).rejects.toMatchObject({ code: ERROR_CODES.INVALID_CREDENTIALS, statusCode: 401 });
  });
});

describe('탈퇴 (#59 · D12: 단계별 멱등, 계정 차단은 마지막)', () => {
  const LATER = '2026-12-01T03:05:00.000Z';

  /** 가입한 사용자와 다른 사용자의 저장·최근 기록, 레거시 토큰 행을 준비한다. */
  const withdrawal = async () => {
    const deps = await registered();
    const { userId } = deps;
    const userCourseStore = new InMemoryUserCourseStore();
    for (const user of [userId, 'other']) {
      await userCourseStore.save({ userId: user, courseId: 'c1', savedAt: NOW });
      await userCourseStore.recordRecent({ userId: user, courseId: 'c2', viewedAt: NOW });
    }
    const authTokenStore = new InMemoryAuthTokenStore({
      tokens: [
        { user_id: userId, sort_key: 'TOKEN#a' },
        { user_id: userId, sort_key: 'TOKEN#b', revoked_at: '2026-11-01T00:00:00.000Z' },
        { user_id: 'other', sort_key: 'TOKEN#c' },
      ],
    });
    const { refreshToken } = await deps.identityProvider.authenticate({
      email: EMAIL,
      password: PASSWORD,
    });
    const all = { ...deps, userCourseStore, authTokenStore, refreshToken };
    const withdraw = (at = NOW) => makeWithdraw({ ...all, now: () => at })(userId);
    return { ...all, withdraw };
  };

  /** 탈퇴가 끝난 상태: 데이터 0건, 프로필 비활성(처음 시각), 토큰 폐기, 로그인·재발급 거부. */
  const expectWithdrawn = async (
    { userId, userCourseStore, userProfileStore, authTokenStore, identityProvider, refreshToken },
    deletedAt = NOW,
  ) => {
    expect(await userCourseStore.getCounts({ userId })).toEqual({
      saved_courses_count: 0,
      recent_courses_count: 0,
    });
    expect(await userCourseStore.getCounts({ userId: 'other' })).toEqual({
      saved_courses_count: 1,
      recent_courses_count: 1,
    });
    expect(userProfileStore.profiles.get(userId)).toMatchObject({
      is_active: false,
      deleted_at: deletedAt,
    });
    expect(authTokenStore.tokensOf(userId).every((t) => t.revoked_at)).toBe(true);
    expect(authTokenStore.tokensOf('other')).toEqual([{ user_id: 'other', sort_key: 'TOKEN#c' }]);
    await expect(
      makeLogin({ identityProvider, userProfileStore })({ email: EMAIL, password: PASSWORD }),
    ).rejects.toMatchObject({ code: ERROR_CODES.INVALID_CREDENTIALS, statusCode: 401 });
    await expect(makeRefreshToken({ identityProvider })({ refreshToken })).rejects.toMatchObject({
      code: ERROR_CODES.INVALID_CREDENTIALS,
      statusCode: 401,
    });
  };

  test('데이터 정리 → 프로필 비활성 → 계정 차단 뒤 로그인과 토큰 재발급이 거부된다', async () => {
    const ctx = await withdrawal();
    await expect(ctx.withdraw()).resolves.toEqual({ message: '회원탈퇴 처리가 완료되었습니다.' });
    expect(ctx.authTokenStore.tokensOf(ctx.userId)).toEqual([
      { user_id: ctx.userId, sort_key: 'TOKEN#a', revoked_at: NOW },
      { user_id: ctx.userId, sort_key: 'TOKEN#b', revoked_at: '2026-11-01T00:00:00.000Z' },
    ]);
    await expectWithdrawn(ctx);
  });

  test('끝난 뒤 다시 불러도 성공하고 처음 탈퇴 시각을 유지한다', async () => {
    const ctx = await withdrawal();
    await ctx.withdraw();
    await expect(ctx.withdraw(LATER)).resolves.toEqual({
      message: '회원탈퇴 처리가 완료되었습니다.',
    });
    await expectWithdrawn(ctx);
  });

  /** [단계 이름, 실패시킬 대상, 처음 호출에서 프로필 비활성까지 끝났는지] */
  const FAULTS = [
    ['1단계 데이터 정리', (ctx) => failOnce(ctx.userCourseStore, 'removeAllForUser'), false],
    ['2단계 프로필 비활성', (ctx) => failOnce(ctx.userProfileStore, 'deactivate'), false],
    ['2단계 레거시 토큰 폐기', (ctx) => failOnce(ctx.authTokenStore, 'revokeAll'), true],
    ['3단계 계정 비활성', (ctx) => ctx.identityProvider.failNext('disableUser', injected()), true],
    [
      '3단계 refresh token 폐기',
      (ctx) => ctx.identityProvider.failNext('signOutEverywhere', injected()),
      true,
    ],
  ];

  test.each(FAULTS)(
    '%s에서 실패해도 다시 부르면 끝까지 완료된다 (QR2.2)',
    async (_step, inject, deactivatedFirst) => {
      const ctx = await withdrawal();
      inject(ctx);

      await expect(ctx.withdraw(NOW)).rejects.toThrow('주입한 실패');
      // 계정 차단이 끝나기 전이므로 사용자는 아직 로그인할 수 있어 탈퇴를 다시 부를 수 있다.
      if (!deactivatedFirst) {
        await expect(
          ctx.identityProvider.authenticate({ email: EMAIL, password: PASSWORD }),
        ).resolves.toBeDefined();
      }

      await expect(ctx.withdraw(LATER)).resolves.toEqual({
        message: '회원탈퇴 처리가 완료되었습니다.',
      });
      await expectWithdrawn(ctx, deactivatedFirst ? NOW : LATER);
    },
  );

  test('프로필이 없으면 계정을 차단하지 않고 토큰도 폐기하지 않는다(기존 순서)', async () => {
    const ctx = await withdrawal();
    const authTokenStore = new InMemoryAuthTokenStore({
      tokens: [{ user_id: 'ghost', sort_key: 'TOKEN#a' }],
    });
    const disableUser = jest.spyOn(ctx.identityProvider, 'disableUser');
    await expect(
      makeWithdraw({
        ...ctx,
        userProfileStore: new InMemoryUserProfileStore(),
        authTokenStore,
        now,
      })('ghost'),
    ).rejects.toMatchObject({ name: 'NotFoundError' });
    expect(authTokenStore.tokensOf('ghost')).toEqual([{ user_id: 'ghost', sort_key: 'TOKEN#a' }]);
    expect(disableUser).not.toHaveBeenCalled();
  });

  test('로그인 보정: 3단계 전에 멈춘 탈퇴 사용자가 로그인하면 401로 거부하고 계정 차단을 마친다', async () => {
    const ctx = await withdrawal();
    ctx.identityProvider.failNext('disableUser', injected());
    await expect(ctx.withdraw()).rejects.toThrow('주입한 실패');

    const login = makeLogin({
      identityProvider: ctx.identityProvider,
      userProfileStore: ctx.userProfileStore,
    });
    await expect(login({ email: EMAIL, password: PASSWORD })).rejects.toMatchObject({
      code: ERROR_CODES.INVALID_CREDENTIALS,
      statusCode: 401,
      details: { message: '아이디 또는 비밀번호가 잘못되었습니다.' },
    });
    // 보정 경로가 계정을 차단했으므로 이제는 공급자 로그인부터 거부된다.
    await expect(
      ctx.identityProvider.authenticate({ email: EMAIL, password: PASSWORD }),
    ).rejects.toMatchObject({ reason: 'INVALID_CREDENTIALS' });
    await expectWithdrawn(ctx);
  });

  test('로그인 보정은 활성 사용자의 로그인을 바꾸지 않는다', async () => {
    const { identityProvider, userProfileStore } = await registered();
    const disableUser = jest.spyOn(identityProvider, 'disableUser');
    await expect(
      makeLogin({ identityProvider, userProfileStore })({ email: EMAIL, password: PASSWORD }),
    ).resolves.toMatchObject({ user: { email: EMAIL } });
    expect(disableUser).not.toHaveBeenCalled();
  });
});

test('프로필 조회는 프로필과 관심·최근 개수를 합친다', async () => {
  const { userProfileStore, userId } = await registered();
  const userCourseStore = {
    getCounts: async () => ({ saved_courses_count: 3, recent_courses_count: 1 }),
  };
  assertImplements('UserCourseStore', userCourseStore, ['getCounts']);
  await expect(
    makeGetProfile({ userProfileStore, userCourseStore })(userId),
  ).resolves.toMatchObject({
    email: EMAIL,
    saved_courses_count: 3,
    recent_courses_count: 1,
  });
});

describe('가입 중 실패 복구 (#58 · D11, QR2.2: 프로필 없는 계정 0건)', () => {
  const userCourseStore = {
    getCounts: async () => ({ saved_courses_count: 0, recent_courses_count: 0 }),
  };
  const DEFAULTS = {
    language: 'ko',
    distance_unit: 'km',
    is_dark_mode_enabled: false,
    allow_location_storage: false,
  };

  /** 트리거의 프로필 저장을 한 번 실패시키고 가입한다. Cognito처럼 계정은 확인된 채 남는다(#70 실측). */
  const registeredWithTriggerFailure = async () => {
    const deps = setup();
    failOnce(deps.userProfileStore, 'create');
    const result = await makeRegister({ ...deps, now })({
      email: EMAIL,
      password: PASSWORD,
      nickname: '산책러',
    });
    return { ...deps, result, userId: `sub-${EMAIL}` };
  };

  test('트리거가 실패해도 가입은 201이고 계정은 확인된 채 프로필만 없다', async () => {
    const { identityProvider, userProfileStore, result, userId } =
      await registeredWithTriggerFailure();
    expect(result).toMatchObject({ message: '회원가입이 완료되었습니다.', user: { id: userId } });
    expect(identityProvider.users.get(EMAIL).confirmed).toBe(true);
    await expect(userProfileStore.get(userId)).resolves.toBeNull();
  });

  test('트리거 실패 → 로그인 → 프로필 조회: 로그인 보정이 프로필을 만들어 조회가 200이다', async () => {
    const { identityProvider, userProfileStore, userId } = await registeredWithTriggerFailure();
    const login = await makeLogin({ identityProvider, userProfileStore, now })({
      email: EMAIL,
      password: PASSWORD,
    });
    expect(login.user).toEqual({ id: userId, email: EMAIL, nickname: '산책러' });
    await expect(
      makeGetProfile({ userProfileStore, userCourseStore })(userId),
    ).resolves.toMatchObject({ email: EMAIL, nickname: '산책러', ...DEFAULTS });
  });

  test('트리거 실패 → 바로 프로필 조회: 조회 보정이 access token의 신원으로 프로필을 만든다', async () => {
    const { identityProvider, userProfileStore, userId } = await registeredWithTriggerFailure();
    const getProfile = makeGetProfile({
      userProfileStore,
      userCourseStore,
      identityProvider,
      now,
    });
    await expect(getProfile(userId, `access-${userId}`)).resolves.toEqual({
      email: EMAIL,
      nickname: '산책러',
      ...DEFAULTS,
      saved_courses_count: 0,
      recent_courses_count: 0,
    });
    await expect(userProfileStore.get(userId)).resolves.toMatchObject({ email: EMAIL });
  });

  test.each([
    ['토큰이 없으면', () => undefined],
    ['토큰 주인이 요청 사용자와 다르면', () => 'access-sub-other@example.com'],
    ['공급자가 토큰을 거부하면', () => 'access-unknown'],
  ])('프로필 조회 보정: %s 기존처럼 404이고 프로필을 만들지 않는다', async (_, tokenOf) => {
    const { identityProvider, userProfileStore, userId } = await registeredWithTriggerFailure();
    await makeRegister({ identityProvider, userProfileStore, now })({
      email: 'other@example.com',
      password: PASSWORD,
    });
    const getProfile = makeGetProfile({
      userProfileStore,
      userCourseStore,
      identityProvider,
      now,
    });
    const create = jest.spyOn(userProfileStore, 'create');
    create.mockClear(); // 앞의 가입 두 번에서 트리거가 부른 기록을 지운다
    await expect(getProfile(userId, tokenOf())).rejects.toMatchObject({
      code: ERROR_CODES.USER_NOT_FOUND,
      statusCode: 404,
    });
    expect(create).not.toHaveBeenCalled();
    await expect(userProfileStore.get(userId)).resolves.toBeNull();
  });

  test('트리거 재호출·보정과 겹쳐도 프로필은 하나이고 먼저 만든 값을 덮어쓰지 않는다', async () => {
    const { identityProvider, userProfileStore, userId } = await registered();
    await userProfileStore.update({ userId, changes: { language: 'en' }, at: NOW });
    const identity = { userId, email: EMAIL, nickname: '다른 닉네임' };
    await makeCreateProfileOnConfirmation({ userProfileStore, now })(identity);
    await makeLogin({ identityProvider, userProfileStore: userProfileStore, now })({
      email: EMAIL,
      password: PASSWORD,
    });
    await Promise.all([
      makeCreateProfileOnConfirmation({ userProfileStore, now })(identity),
      makeGetProfile({ userProfileStore, userCourseStore, identityProvider, now })(
        userId,
        `access-${userId}`,
      ),
    ]);
    await expect(userProfileStore.get(userId)).resolves.toMatchObject({
      nickname: '산책러',
      language: 'en',
    });
  });

  test('트리거 유스케이스: 신원(sub, email)이 없으면 저장하지 않고 실패한다', async () => {
    const userProfileStore = new InMemoryUserProfileStore();
    const create = jest.spyOn(userProfileStore, 'create');
    await expect(
      makeCreateProfileOnConfirmation({ userProfileStore, now })({ email: EMAIL }),
    ).rejects.toThrow('no sub or email');
    expect(create).not.toHaveBeenCalled();
  });
});
