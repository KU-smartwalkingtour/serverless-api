/**
 * #65 품질 시나리오 QR2.2 (Consistency, 신원 생명주기). 보고서 8.2, P3 2·3절, TO_BE D12·D13.
 *
 * 자극: 가입 또는 탈퇴 중 일부 단계가 실패한다.
 * 응답 기준: 중간 상태가 남지 않거나 재시도로 수렴한다.
 * 측정 기준: 프로필 없는 확인 계정 0건(트리거 + 로그인·조회 보정), 탈퇴 각 단계 실패 후 재호출로 완료되고
 *           남은 사용자 데이터 0건, 탈퇴 후 refresh token 재발급 거부.
 *
 * 조립: Identity·UserActivity handler와 가입 확인 트리거 handler를 그대로 쓰고, DynamoDB는 조건식을 실제로
 * 평가하는 가짜 테이블, Cognito는 계정 상태를 기억하는 가짜 User Pool로 바꾼다. AWS에는 요청하지 않는다(QR1.3).
 */
const { buildEvent, toSnapshot, useFixedClock } = require('../helpers/api-harness');
const { DynamoDBDocumentClient } = require('@aws-sdk/lib-dynamodb');
const { createFakeTables } = require('../contracts/support/fakeDynamoTable');
const { createFakeCognito, cognitoError } = require('./support/fakeCognito');

const identity = require('../../services/identity/handler');
const userActivity = require('../../services/user-activity/handler');
const postConfirmation = require('../../services/identity-post-confirmation/handler');
const { TABLES } = require('../../src/config/dynamodb');
const { COURSE_ID, courseItem } = require('../fixtures/courses');

useFixedClock();

const EMAIL = 'qr22@example.com';
const PASSWORD = 'Walk1234!';
const primaryIndex = { hashKey: 'user_id', rangeKey: 'sort_key' };

let db;
let cognito;
beforeEach(() => {
  db = createFakeTables({
    client: DynamoDBDocumentClient,
    tables: {
      [TABLES.USER]: {
        primaryIndex,
        globalIndexes: { EmailIndex: { hashKey: 'email', rangeKey: 'sort_key' } },
      },
      [TABLES.USER_COURSE]: { primaryIndex },
      [TABLES.AUTH_DATA]: { primaryIndex },
      [TABLES.COURSE_DATA]: { primaryIndex: { hashKey: 'course_id' } },
    },
  });
  db.table(TABLES.COURSE_DATA).put(courseItem());
  cognito = createFakeCognito({ postConfirmation: postConfirmation.handler });
});
afterEach(() => {
  db.restore();
  cognito.restore();
});

/** 요청 하나. session이 있으면 JWT Authorizer를 통과한 요청(claims.sub)과 Authorization 헤더를 붙인다. */
const call = async (handler, routeKey, { session, body, headers = {}, pathParameters } = {}) =>
  toSnapshot(
    await handler(
      buildEvent(routeKey, {
        body,
        pathParameters,
        userId: session ? session.userId : null,
        headers: session ? { authorization: `Bearer ${session.accessToken}`, ...headers } : headers,
      }),
    ),
  );

const register = () =>
  call(identity.handler, 'POST /auth/register', {
    body: { email: EMAIL, password: PASSWORD, nickname: '품질' },
  });
const login = () =>
  call(identity.handler, 'POST /auth/login', { body: { email: EMAIL, password: PASSWORD } });
const refresh = (refreshToken) =>
  call(identity.handler, 'POST /auth/refresh-token', { body: { refreshToken } });
const sessionOf = (loginRes) => ({
  userId: loginRes.body.user?.id ?? cognito.user(EMAIL).sub,
  accessToken: loginRes.body.accessToken,
  refreshToken: loginRes.body.refreshToken,
});
const getProfile = (session) => call(identity.handler, 'GET /user/profile', { session });
const withdraw = (session) => call(identity.handler, 'DELETE /user/withdraw', { session });

const profileRow = (userId) =>
  db
    .table(TABLES.USER)
    .items()
    .find((i) => i.user_id === userId && i.sort_key === 'USER_INFO_ITEM');
const userCourseRows = (userId) =>
  db
    .table(TABLES.USER_COURSE)
    .items()
    .filter((i) => i.user_id === userId);
const activeTokens = (userId) =>
  db
    .table(TABLES.AUTH_DATA)
    .items()
    .filter((i) => i.user_id === userId && i.revoked_at === undefined);

/** 확인된 계정 중 프로필이 없는 계정 수. QR2.2 측정 기준(0건). */
const confirmedWithoutProfile = () =>
  [EMAIL].filter((email) => cognito.user(email)?.confirmed && !profileRow(cognito.user(email).sub))
    .length;

describe('QR2.2 가입: 프로필 없는 확인 계정 0건', () => {
  test('정상: 가입 확인 트리거가 프로필을 만들고, 가입 API는 프로필을 쓰지 않는다', async () => {
    const res = await register();
    expect(res.statusCode).toBe(201);
    const { sub } = cognito.user(EMAIL);
    expect(cognito.user(EMAIL)).toMatchObject({ confirmed: true });
    expect(profileRow(sub)).toMatchObject({ email: EMAIL, nickname: '품질', is_active: true });
    expect(confirmedWithoutProfile()).toBe(0);
  });

  test('트리거 실패 → 가입 201, 계정은 확인됨(프로필 없음) → 로그인 보정 → 0건', async () => {
    db.failNext('Put', TABLES.USER, new Error('USER_TABLE 쓰기 실패 주입'));
    expect((await register()).statusCode).toBe(201);
    expect(cognito.user(EMAIL).confirmed).toBe(true);
    expect(confirmedWithoutProfile()).toBe(1); // 중간 상태

    const res = await login();
    expect(res.statusCode).toBe(200);
    expect(res.body.user).toEqual({ id: cognito.user(EMAIL).sub, email: EMAIL, nickname: '품질' });
    expect(confirmedWithoutProfile()).toBe(0); // 수렴
  });

  test('트리거 실패 → 로그인 보정도 실패 → 로그인은 200 → 프로필 조회 보정 → 0건', async () => {
    db.failNext('Put', TABLES.USER, new Error('트리거 쓰기 실패 주입'));
    await register();
    db.failNext('Put', TABLES.USER, new Error('로그인 보정 쓰기 실패 주입'));
    const res = await login();
    expect(res.statusCode).toBe(200);
    expect(res.body.user).toEqual({ email: EMAIL });
    expect(confirmedWithoutProfile()).toBe(1);

    const profile = await getProfile(sessionOf(res));
    expect(profile.statusCode).toBe(200);
    expect(profile.body).toMatchObject({ email: EMAIL, nickname: '품질' });
    expect(confirmedWithoutProfile()).toBe(0);
  });

  test('트리거와 보정이 겹쳐도 프로필은 하나이고 처음 값이 유지된다', async () => {
    db.failNext('Put', TABLES.USER, new Error('트리거 쓰기 실패 주입'));
    await register();
    const results = await Promise.all([login(), login(), login()]);
    for (const res of results) expect(res.statusCode).toBe(200);
    const { sub } = cognito.user(EMAIL);
    expect(
      db
        .table(TABLES.USER)
        .items()
        .filter((i) => i.user_id === sub),
    ).toHaveLength(1);
  });
});

describe('QR2.2 탈퇴: 각 단계 실패 후 재호출로 완료, 남은 사용자 데이터 0건', () => {
  /** 가입·로그인하고 저장 코스, 걷기 기록, 레거시 토큰 행을 남긴다. */
  const signedUpUser = async () => {
    await register();
    const session = sessionOf(await login());
    const save = await call(userActivity.handler, 'PUT /user/courses/saved-courses/{courseId}', {
      session,
      pathParameters: { courseId: COURSE_ID },
    });
    expect(save.statusCode).toBe(201);
    const walk = await call(userActivity.handler, 'POST /user/stats/walk', {
      session,
      body: { distance_km: 3 },
      headers: { 'idempotency-key': 'qr22-walk-1' },
    });
    expect(walk.statusCode).toBe(200);
    db.table(TABLES.AUTH_DATA).put({ user_id: session.userId, sort_key: 'TOKEN#legacy' });
    expect(userCourseRows(session.userId).length).toBeGreaterThan(0);
    return session;
  };

  /** 탈퇴가 끝난 상태: 데이터 0건, 프로필 비활성, 토큰 폐기, 계정 비활성, refresh·로그인 거부. */
  const expectWithdrawn = async (session) => {
    expect(userCourseRows(session.userId)).toEqual([]);
    expect(profileRow(session.userId)).toMatchObject({ is_active: false });
    expect(profileRow(session.userId).deleted_at).toEqual(expect.any(String));
    expect(activeTokens(session.userId)).toEqual([]);
    expect(cognito.user(EMAIL).enabled).toBe(false);
    expect((await refresh(session.refreshToken)).statusCode).toBe(401);
    expect((await login()).statusCode).toBe(401);
  };

  test('실패 없음: 한 번에 끝난다', async () => {
    const session = await signedUpUser();
    expect((await withdraw(session)).statusCode).toBe(200);
    await expectWithdrawn(session);
  });

  const failures = [
    [
      '1단계 사용자 데이터 삭제(BatchWriteItem)',
      () => db.failNext('BatchWrite', TABLES.USER_COURSE, new Error('배치 삭제 실패')),
    ],
    [
      '2단계 프로필 비활성(UpdateItem)',
      () => db.failNext('Update', TABLES.USER, new Error('프로필 갱신 실패')),
    ],
    [
      '2단계 레거시 토큰 폐기(UpdateItem)',
      () => db.failNext('Update', TABLES.AUTH_DATA, new Error('토큰 폐기 실패')),
    ],
    [
      '3단계 계정 비활성(AdminDisableUser)',
      () =>
        cognito.failNext(
          'AdminDisableUser',
          cognitoError('InternalErrorException', 'Cognito 장애'),
        ),
    ],
    [
      '3단계 전역 로그아웃(AdminUserGlobalSignOut)',
      () =>
        cognito.failNext(
          'AdminUserGlobalSignOut',
          cognitoError('InternalErrorException', 'Cognito 장애'),
        ),
    ],
  ];

  test.each(failures)('%s 실패 → 500 → 같은 요청 재호출 200 → 완료', async (_step, inject) => {
    const session = await signedUpUser();
    inject();
    const first = await withdraw(session);
    expect(first.statusCode).toBeGreaterThanOrEqual(500);
    const retry = await withdraw(session);
    expect(retry.statusCode).toBe(200);
    await expectWithdrawn(session);
  });

  test('재호출해도 탈퇴 시각은 처음 값이다', async () => {
    const session = await signedUpUser();
    await withdraw(session);
    const first = profileRow(session.userId).deleted_at;
    jest.setSystemTime(new Date('2026-12-01T04:00:00.000Z'));
    try {
      expect((await withdraw(session)).statusCode).toBe(200);
      expect(profileRow(session.userId).deleted_at).toBe(first);
    } finally {
      jest.setSystemTime(new Date('2026-12-01T03:00:00.000Z'));
    }
  });
});
