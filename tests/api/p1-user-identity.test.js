/**
 * #49 실제 핸들러 회귀 검사: UserActivity·Identity 도메인 핸들러(#52)가 새 유스케이스와 포트를 거치는지,
 * 의도적으로 바꾼 동작(삭제된 코스 제외, 손상된 누적값 오류, 최근 기록 결과의 정확한 시각)을 확인한다.
 * 기존 응답 형식은 uc2-user-activity·identity 스냅샷이 확인한다. 이 파일은 스냅샷을 만들지 않는다.
 */
const { USER_ID, awsError, invoke, useFixedClock } = require('../helpers/api-harness');

const { mockClient } = require('aws-sdk-client-mock');
const {
  DynamoDBDocumentClient,
  BatchGetCommand,
  BatchWriteCommand,
  GetCommand,
  PutCommand,
  QueryCommand,
  UpdateCommand,
  TransactWriteCommand,
} = require('@aws-sdk/lib-dynamodb');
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

const identity = require('../../services/identity/handler');
const userActivity = require('../../services/user-activity/handler');
const { TABLES, GSI } = require('../../src/config/dynamodb');
const {
  COURSE_ID,
  COGNITO_SUB,
  USER_EMAIL,
  courseItem,
  courseList,
  savedLinks,
  userInfoItem,
  authenticationResult,
} = require('../fixtures/api');

const ddbMock = mockClient(DynamoDBDocumentClient);
const cognitoMock = mockClient(CognitoIdentityProviderClient);

useFixedClock();
const NOW = '2026-12-01T03:00:00.000Z';

const inputs = (command) => ddbMock.commandCalls(command).map((call) => call.args[0].input);
const conditionFailed = () =>
  awsError('ConditionalCheckFailedException', 'The conditional request failed');
const recentKey = { user_id: USER_ID, sort_key: `RECENT#${COURSE_ID}` };

beforeEach(() => {
  ddbMock.reset();
  cognitoMock.reset();
  ddbMock.onAnyCommand().rejects(new Error('테스트에 등록하지 않은 DynamoDB 호출'));
  cognitoMock.onAnyCommand().rejects(new Error('테스트에 등록하지 않은 Cognito 호출'));
  ddbMock.on(GetCommand).resolves({});
  ddbMock
    .on(GetCommand, { TableName: TABLES.COURSE_DATA, Key: { course_id: COURSE_ID } })
    .callsFake(() => ({ Item: courseItem() }));
});

describe('PUT /user/courses/recent-courses/{courseId}', () => {
  const route = 'PUT /user/courses/recent-courses/{courseId}';
  const request = { pathParameters: { courseId: COURSE_ID } };

  test('200 재요청: 조건 실패면 강한 일관성 단건 조회로 저장된 시각을 돌려주고 GSI를 다시 읽지 않는다', async () => {
    const stored = {
      ...recentKey,
      course_id: COURSE_ID,
      viewed_at: '2026-11-28T08:00:00.000Z',
      // 이번 요청보다 늦은 기록이 이미 있다(뒤늦게 도착한 요청).
      updated_at: '2026-12-01T04:00:00.000Z',
    };
    ddbMock
      .on(UpdateCommand, { TableName: TABLES.USER_COURSE, Key: recentKey })
      .rejects(conditionFailed());
    ddbMock
      .on(GetCommand, { TableName: TABLES.USER_COURSE, Key: recentKey, ConsistentRead: true })
      .resolves({ Item: stored });

    const res = await invoke(userActivity.handler, route, request);

    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({
      message: '이미 목록에 있는 코스를 업데이트했습니다.',
      data: {
        user_id: USER_ID,
        sort_key: `RECENT#${COURSE_ID}`,
        course_id: COURSE_ID,
        viewed_at: stored.viewed_at,
        updated_at: stored.updated_at,
      },
      created: false,
    });
    expect(inputs(QueryCommand)).toEqual([]);
    expect(inputs(UpdateCommand)).toHaveLength(1);
  });

  test('201 신규: 쓰기 한 번으로 끝나고 이번 시각을 최초·마지막 조회 시각으로 돌려준다', async () => {
    ddbMock.on(UpdateCommand, { TableName: TABLES.USER_COURSE, Key: recentKey }).resolves({});
    const res = await invoke(userActivity.handler, route, request);
    expect(res.statusCode).toBe(201);
    expect(res.body.data).toMatchObject({ viewed_at: NOW, updated_at: NOW });
    expect(inputs(UpdateCommand)[0]).toMatchObject({ ReturnValues: 'ALL_OLD' });
    expect(inputs(QueryCommand)).toEqual([]);
  });
});

describe('GET /user/courses/saved-courses', () => {
  const route = 'GET /user/courses/saved-courses';

  test('200: 삭제된 코스의 저장 기록은 빈 카드 없이 빼고 저장 순서를 유지한다', async () => {
    ddbMock
      .on(QueryCommand, { TableName: TABLES.USER_COURSE, IndexName: GSI.SAVED_COURSE })
      .resolves({
        Items: [
          savedLinks(USER_ID)[0],
          {
            user_id: USER_ID,
            sort_key: 'SAVED#deleted_course',
            course_id: 'deleted_course',
            saved_at: '2026-11-29T12:00:00.000Z',
          },
          savedLinks(USER_ID)[1],
        ],
      });
    ddbMock.on(BatchGetCommand).callsFake(() => ({
      Responses: { [TABLES.COURSE_DATA]: courseList() },
    }));

    const res = await invoke(userActivity.handler, route);

    expect(res.statusCode).toBe(200);
    expect(res.body.map((card) => [card.course_id, card.saved_at])).toEqual([
      [COURSE_ID, '2026-11-30T10:00:00.000Z'],
      ['seoultrail_8', '2026-11-29T10:00:00.000Z'],
    ]);
    expect(res.body.every((card) => card.course_name)).toBe(true);
  });

  test('500: 코스 일괄 조회가 실패하면 일부 목록을 반환하지 않는다', async () => {
    ddbMock
      .on(QueryCommand, { TableName: TABLES.USER_COURSE, IndexName: GSI.SAVED_COURSE })
      .resolves({ Items: savedLinks(USER_ID) });
    ddbMock.on(BatchGetCommand).rejects(new Error('일시적 장애'));

    const res = await invoke(userActivity.handler, route);

    expect(res.statusCode).toBe(500);
    expect(res.body.error.code).toBe('UNEXPECTED_ERROR');
  });
});

describe('GET /user/stats', () => {
  const route = 'GET /user/stats';
  const activityKey = {
    TableName: TABLES.USER,
    Key: { user_id: USER_ID, sort_key: 'USER_ACTIVITY_ITEM' },
  };

  test('200: 위치만 저장된 활동 행은 거리 0과 그 행의 갱신 시각을 준다', async () => {
    ddbMock.on(GetCommand, activityKey).resolves({
      Item: { user_id: USER_ID, latitude: 37.5, longitude: 127, updated_at: NOW },
    });
    for (const handler of [userActivity.handler]) {
      const res = await invoke(handler, route);
      expect(res).toMatchObject({
        statusCode: 200,
        body: { user_id: USER_ID, total_walk_distance_km: 0, updated_at: NOW },
      });
    }
  });

  test.each([-3, 'abc', null])(
    '500: 손상된 누적값(%j)은 0으로 숨기지 않고 오류로 응답하며 아무것도 쓰지 않는다',
    async (total) => {
      ddbMock.on(GetCommand, activityKey).resolves({
        Item: { user_id: USER_ID, total_walk_distance_km: total, updated_at: NOW },
      });
      for (const handler of [userActivity.handler]) {
        const res = await invoke(handler, route);
        expect(res.statusCode).toBe(500);
        expect(res.body.error.code).toBe('UNEXPECTED_ERROR');
      }
      expect(inputs(UpdateCommand)).toEqual([]);
    },
  );
});

describe('POST /user/stats/walk', () => {
  const route = 'POST /user/stats/walk';

  test('200: STATS가 없으면 옛 활동 행 누적값에서 이어 더해 WALK#·STATS를 한 트랜잭션으로 쓴다 (#57)', async () => {
    ddbMock
      .on(GetCommand, {
        TableName: TABLES.USER,
        Key: { user_id: USER_ID, sort_key: 'USER_ACTIVITY_ITEM' },
      })
      .resolves({ Item: { user_id: USER_ID, total_walk_distance_km: 10, updated_at: NOW } });
    ddbMock.on(TransactWriteCommand).resolves({});
    const res = await invoke(userActivity.handler, route, {
      body: { distance_km: 3.2 },
      headers: { 'idempotency-key': 'walk-1' },
    });
    expect(res).toMatchObject({ statusCode: 200, body: { new_total: 13.2 } });
    expect(res.headers).not.toHaveProperty('X-Idempotency-Warning');
    const [{ TransactItems }] = inputs(TransactWriteCommand);
    expect(TransactItems.map((item) => Object.keys(item)[0])).toEqual(['Put', 'Update']);
    expect(TransactItems[0].Put).toMatchObject({
      TableName: TABLES.USER_COURSE,
      Item: {
        user_id: USER_ID,
        sort_key: 'WALK#walk-1',
        distance_km: 3.2,
        walked_at: NOW,
        new_total: 13.2,
      },
      ConditionExpression: 'attribute_not_exists(sort_key)',
    });
    expect(TransactItems[1].Update).toMatchObject({
      TableName: TABLES.USER_COURSE,
      Key: { user_id: USER_ID, sort_key: 'STATS' },
    });
    // 옛 활동 행에는 쓰지 않는다.
    expect(inputs(UpdateCommand)).toEqual([]);
  });

  test('500: 저장된 옛 누적값이 손상되면 아무것도 쓰지 않고 오류로 응답한다', async () => {
    ddbMock
      .on(GetCommand, {
        TableName: TABLES.USER,
        Key: { user_id: USER_ID, sort_key: 'USER_ACTIVITY_ITEM' },
      })
      .resolves({ Item: { user_id: USER_ID, total_walk_distance_km: -1 } });
    const res = await invoke(userActivity.handler, route, { body: { distance_km: 1 } });
    expect(res.statusCode).toBe(500);
    expect(inputs(TransactWriteCommand)).toEqual([]);
  });
});

describe('PUT /user/coordinates', () => {
  const route = 'PUT /user/coordinates';

  test('200: 활동 행에 위치와 갱신 시각만 쓰고 누적 거리는 건드리지 않는다', async () => {
    ddbMock.on(UpdateCommand, { TableName: TABLES.USER }).resolves({});
    const res = await invoke(userActivity.handler, route, {
      body: { latitude: 37.5, longitude: 127.1 },
    });
    expect(res.statusCode).toBe(200);
    expect(inputs(UpdateCommand)).toEqual([
      {
        TableName: TABLES.USER,
        Key: { user_id: USER_ID, sort_key: 'USER_ACTIVITY_ITEM' },
        UpdateExpression: 'set latitude = :lat, longitude = :lon, updated_at = :now',
        ExpressionAttributeValues: { ':lat': 37.5, ':lon': 127.1, ':now': NOW },
      },
    ]);
  });
});

describe('DELETE /user/withdraw', () => {
  const route = 'DELETE /user/withdraw';
  const profileKey = {
    TableName: TABLES.USER,
    Key: { user_id: USER_ID, sort_key: 'USER_INFO_ITEM' },
  };

  const userCourseRows = [
    { user_id: USER_ID, sort_key: `SAVED#${COURSE_ID}` },
    { user_id: USER_ID, sort_key: 'WALK#req-1' },
    { user_id: USER_ID, sort_key: 'STATS' },
  ];
  const cognitoInputs = (command) =>
    cognitoMock.commandCalls(command).map((call) => call.args[0].input);
  // tests/helpers/api-harness.js가 넣는 테스트용 User Pool ID
  const pool = { UserPoolId: 'ap-northeast-2_TESTPOOL', Username: USER_ID };

  test('200 (#59): 데이터 정리 → 프로필 비활성·토큰 폐기 → 계정 비활성 → 전역 로그아웃 순서로 실행한다', async () => {
    ddbMock.on(QueryCommand, { TableName: TABLES.USER_COURSE }).resolves({ Items: userCourseRows });
    ddbMock.on(BatchWriteCommand).resolves({});
    ddbMock.on(UpdateCommand, profileKey).resolves({
      Attributes: { ...userInfoItem(USER_ID), is_active: false, deleted_at: NOW },
    });
    ddbMock
      .on(QueryCommand, { TableName: TABLES.AUTH_DATA })
      .resolvesOnce({
        Items: [{ user_id: USER_ID, sort_key: 'TOKEN#a' }],
        LastEvaluatedKey: { user_id: USER_ID, sort_key: 'TOKEN#a' },
      })
      .resolves({ Items: [{ user_id: USER_ID, sort_key: 'TOKEN#b' }] });
    ddbMock.on(UpdateCommand, { TableName: TABLES.AUTH_DATA }).resolves({});
    cognitoMock.on(AdminDisableUserCommand).resolves({});
    cognitoMock.on(AdminUserGlobalSignOutCommand).resolves({});

    const res = await invoke(identity.handler, route);

    expect(res.statusCode).toBe(200);
    // 1단계: 사용자 파티션을 지운다.
    expect(inputs(BatchWriteCommand)).toEqual([
      {
        RequestItems: {
          [TABLES.USER_COURSE]: userCourseRows.map((Key) => ({ DeleteRequest: { Key } })),
        },
      },
    ]);
    // 3단계: User Pool에서 sub로 계정을 비활성화하고 refresh token을 폐기한다.
    expect(cognitoInputs(AdminDisableUserCommand)).toEqual([pool]);
    expect(cognitoInputs(AdminUserGlobalSignOutCommand)).toEqual([pool]);
    // 순서: 배치 삭제 → 프로필 갱신 → 계정 비활성 → 전역 로그아웃
    const [batch] = ddbMock.commandCalls(BatchWriteCommand);
    const [profileUpdate] = ddbMock.commandCalls(UpdateCommand);
    const [disable] = cognitoMock.commandCalls(AdminDisableUserCommand);
    const [signOut] = cognitoMock.commandCalls(AdminUserGlobalSignOutCommand);
    expect(batch.calledBefore(profileUpdate)).toBe(true);
    expect(profileUpdate.calledBefore(disable)).toBe(true);
    expect(disable.calledBefore(signOut)).toBe(true);

    const updates = inputs(UpdateCommand);
    expect(updates[0]).toMatchObject({
      ...profileKey,
      ExpressionAttributeValues: { ':inactive': false, ':deletedAt': NOW, ':active': true },
    });
    expect(
      updates.slice(1).map((u) => [u.TableName, u.Key.sort_key, u.ExpressionAttributeValues]),
    ).toEqual([
      [TABLES.AUTH_DATA, 'TOKEN#a', { ':now': NOW }],
      [TABLES.AUTH_DATA, 'TOKEN#b', { ':now': NOW }],
    ]);
  });

  test('500: 프로필이 없으면 토큰을 조회·폐기하지 않고 계정도 차단하지 않는다(기존 순서 유지)', async () => {
    ddbMock.on(QueryCommand, { TableName: TABLES.USER_COURSE }).resolves({ Items: [] });
    ddbMock.on(UpdateCommand, profileKey).rejects(conditionFailed());
    const res = await invoke(identity.handler, route);
    expect(res.statusCode).toBe(500);
    expect(inputs(QueryCommand).map((q) => q.TableName)).toEqual([TABLES.USER_COURSE]);
    expect(cognitoMock.calls()).toHaveLength(0);
  });

  test('500 → 재호출 200 (#59, QR2.2): 계정 비활성이 실패해도 다시 부르면 끝나고 탈퇴 시각은 처음 값이다', async () => {
    ddbMock.on(QueryCommand, { TableName: TABLES.USER_COURSE }).resolves({ Items: [] });
    ddbMock.on(QueryCommand, { TableName: TABLES.AUTH_DATA }).resolves({ Items: [] });
    ddbMock
      .on(UpdateCommand, profileKey)
      .resolvesOnce({ Attributes: { ...userInfoItem(USER_ID), is_active: false, deleted_at: NOW } })
      .rejects(conditionFailed());
    ddbMock
      .on(GetCommand, profileKey)
      .resolves({ Item: { ...userInfoItem(USER_ID), is_active: false, deleted_at: NOW } });
    cognitoMock
      .on(AdminDisableUserCommand)
      .rejectsOnce(awsError('InternalErrorException', 'boom'))
      .resolves({});
    cognitoMock.on(AdminUserGlobalSignOutCommand).resolves({});

    expect((await invoke(identity.handler, route)).statusCode).toBe(500);
    expect(cognitoMock.commandCalls(AdminUserGlobalSignOutCommand)).toHaveLength(0);

    expect((await invoke(identity.handler, route)).statusCode).toBe(200);
    expect(cognitoInputs(AdminDisableUserCommand)).toEqual([pool, pool]);
    expect(cognitoInputs(AdminUserGlobalSignOutCommand)).toEqual([pool]);
    // 두 번째 호출은 조건 실패 뒤 강한 일관성 읽기로 이미 탈퇴한 프로필을 확인하고 쓰지 않는다.
    expect(inputs(GetCommand).filter((g) => g.TableName === TABLES.USER)).toEqual([
      { ...profileKey, ConsistentRead: true },
    ]);
  });

  test('200 (#59): Cognito에 계정이 이미 없으면(UserNotFound) 차단할 것이 없으므로 성공한다', async () => {
    ddbMock.on(QueryCommand, { TableName: TABLES.USER_COURSE }).resolves({ Items: [] });
    ddbMock.on(QueryCommand, { TableName: TABLES.AUTH_DATA }).resolves({ Items: [] });
    ddbMock.on(UpdateCommand, profileKey).resolves({
      Attributes: { ...userInfoItem(USER_ID), is_active: false, deleted_at: NOW },
    });
    cognitoMock
      .on(AdminDisableUserCommand)
      .rejects(awsError('UserNotFoundException', 'User does not exist.'));
    cognitoMock
      .on(AdminUserGlobalSignOutCommand)
      .rejects(awsError('UserNotFoundException', 'User does not exist.'));
    expect((await invoke(identity.handler, route)).statusCode).toBe(200);
  });
});

describe('POST /auth/register', () => {
  const route = 'POST /auth/register';
  const body = { email: USER_EMAIL, password: 'password-1234', nickname: '산책러' };

  // #58 · D11: 프로필은 가입 확인 트리거(services/identity-post-confirmation)가 만든다. 가입 API는 쓰지 않는다.
  test('201: 자동 확인이 실패해도 가입을 계속하고, 가입 API는 프로필을 쓰지 않는다 (#58)', async () => {
    cognitoMock.on(SignUpCommand).resolves({ UserSub: COGNITO_SUB });
    cognitoMock.on(AdminConfirmSignUpCommand).rejects(new Error('관리자 확인 실패'));

    const res = await invoke(identity.handler, route, { userId: null, body });

    expect(res.statusCode).toBe(201);
    expect(cognitoMock.commandCalls(AdminUpdateUserAttributesCommand)).toHaveLength(0);
    expect(inputs(PutCommand)).toEqual([]);
  });

  test('201: 가입 확인 트리거가 실패해도(Cognito가 확인 호출을 실패로 돌려줌) 가입은 201이다 (#58, #70 실측)', async () => {
    cognitoMock.on(SignUpCommand).resolves({ UserSub: COGNITO_SUB });
    cognitoMock
      .on(AdminConfirmSignUpCommand)
      .rejects(
        awsError(
          'UserLambdaValidationException',
          'PostConfirmation failed with error profile write failed.',
        ),
      );

    const res = await invoke(identity.handler, route, { userId: null, body });

    expect(res.statusCode).toBe(201);
    expect(res.body.user).toEqual({ id: COGNITO_SUB, email: USER_EMAIL, nickname: '산책러' });
    expect(inputs(PutCommand)).toEqual([]);
  });

  test('409: 이미 있는 이메일은 Cognito 오류를 기존 코드로 바꾸고 프로필을 쓰지 않는다', async () => {
    cognitoMock.on(SignUpCommand).rejects(awsError('UsernameExistsException', 'exists'));
    const res = await invoke(identity.handler, route, { userId: null, body });
    expect(res.statusCode).toBe(409);
    expect(res.body.error.code).toBe('EMAIL_ALREADY_EXISTS');
    expect(inputs(PutCommand)).toEqual([]);
  });
});

describe('POST /auth/login', () => {
  const route = 'POST /auth/login';

  test('200: 프로필이 아직 없으면 user에 이메일만 담는다', async () => {
    cognitoMock.on(InitiateAuthCommand).resolves({ AuthenticationResult: authenticationResult() });
    ddbMock.on(QueryCommand, { TableName: TABLES.USER, IndexName: 'EmailIndex' }).resolves({
      Items: [],
    });
    const res = await invoke(identity.handler, route, {
      userId: null,
      body: { email: USER_EMAIL, password: 'password-1234' },
    });
    expect(res).toMatchObject({ statusCode: 200, body: { user: { email: USER_EMAIL } } });
    expect(res.body.user).toEqual({ email: USER_EMAIL });
  });
});

describe('#58 · D11 프로필 보정 경로 (가입 확인 트리거가 실패한 계정)', () => {
  const profileRow = {
    user_id: COGNITO_SUB,
    sort_key: 'USER_INFO_ITEM',
    email: USER_EMAIL,
    nickname: '산책러',
    is_active: true,
    created_at: NOW,
    updated_at: NOW,
    deleted_at: null,
    language: 'ko',
    distance_unit: 'km',
    is_dark_mode_enabled: false,
    allow_location_storage: false,
  };
  const cognitoUser = () =>
    cognitoMock.on(GetUserCommand, { AccessToken: 'test-access-token' }).resolves({
      Username: COGNITO_SUB,
      UserAttributes: [
        { Name: 'sub', Value: COGNITO_SUB },
        { Name: 'email', Value: USER_EMAIL },
        { Name: 'nickname', Value: '산책러' },
      ],
    });

  test('POST /auth/login: 이메일 색인에 프로필이 없으면 Cognito 신원으로 조건부 생성하고 user를 채운다', async () => {
    cognitoMock.on(InitiateAuthCommand).resolves({ AuthenticationResult: authenticationResult() });
    cognitoUser();
    ddbMock
      .on(QueryCommand, { TableName: TABLES.USER, IndexName: 'EmailIndex' })
      .resolves({ Items: [] });
    ddbMock.on(PutCommand, { TableName: TABLES.USER }).resolves({});

    const res = await invoke(identity.handler, 'POST /auth/login', {
      userId: null,
      body: { email: USER_EMAIL, password: 'password-1234' },
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.user).toEqual({ id: COGNITO_SUB, email: USER_EMAIL, nickname: '산책러' });
    expect(inputs(PutCommand)).toEqual([
      {
        TableName: TABLES.USER,
        Item: profileRow,
        ConditionExpression: 'attribute_not_exists(user_id)',
      },
    ]);
  });

  test('POST /auth/login: 보정이 실패해도 로그인은 200이고 기존처럼 이메일만 준다', async () => {
    cognitoMock.on(InitiateAuthCommand).resolves({ AuthenticationResult: authenticationResult() });
    cognitoMock.on(GetUserCommand).rejects(awsError('InternalErrorException', 'Cognito 오류'));
    ddbMock
      .on(QueryCommand, { TableName: TABLES.USER, IndexName: 'EmailIndex' })
      .resolves({ Items: [] });

    const res = await invoke(identity.handler, 'POST /auth/login', {
      userId: null,
      body: { email: USER_EMAIL, password: 'password-1234' },
    });

    expect(res.statusCode).toBe(200);
    expect(res.body.user).toEqual({ email: USER_EMAIL });
    expect(inputs(PutCommand)).toEqual([]);
  });

  test('GET /user/profile: 프로필이 없으면 요청의 access token으로 만들고 200을 준다', async () => {
    cognitoUser();
    ddbMock.on(PutCommand, { TableName: TABLES.USER }).resolves({});
    ddbMock.on(QueryCommand, { TableName: TABLES.USER_COURSE }).resolves({ Count: 0 });

    const res = await invoke(identity.handler, 'GET /user/profile', {
      userId: COGNITO_SUB,
      headers: { authorization: 'Bearer test-access-token' },
    });

    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({
      email: USER_EMAIL,
      nickname: '산책러',
      language: 'ko',
      saved_courses_count: 0,
      recent_courses_count: 0,
    });
    expect(inputs(PutCommand)).toEqual([
      {
        TableName: TABLES.USER,
        Item: profileRow,
        ConditionExpression: 'attribute_not_exists(user_id)',
      },
    ]);
  });

  test('GET /user/profile: 토큰 주인이 요청 사용자와 다르면 기존처럼 404이고 프로필을 쓰지 않는다', async () => {
    cognitoUser();
    const res = await invoke(identity.handler, 'GET /user/profile', {
      userId: USER_ID,
      headers: { authorization: 'Bearer test-access-token' },
    });
    expect(res.statusCode).toBe(404);
    expect(res.body.error.code).toBe('USER_NOT_FOUND');
    expect(inputs(PutCommand)).toEqual([]);
  });

  test('GET /user/profile: Cognito가 토큰을 거부하면 기존처럼 404다', async () => {
    cognitoMock
      .on(GetUserCommand)
      .rejects(awsError('NotAuthorizedException', 'Access Token has been revoked'));
    const res = await invoke(identity.handler, 'GET /user/profile', {
      userId: COGNITO_SUB,
      headers: { authorization: 'Bearer test-access-token' },
    });
    expect(res.statusCode).toBe(404);
    expect(inputs(PutCommand)).toEqual([]);
  });
});
