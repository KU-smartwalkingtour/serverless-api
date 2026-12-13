/**
 * #58 · D11: Cognito Post-Confirmation 트리거 핸들러. aws-sdk-client-mock으로 DynamoDB를 대신한다(QR1.3).
 * Cognito 이벤트 모양: https://docs.aws.amazon.com/cognito/latest/developerguide/user-pool-lambda-post-confirmation.html
 */
const { mockClient } = require('aws-sdk-client-mock');
const { DynamoDBDocumentClient, GetCommand, PutCommand } = require('@aws-sdk/lib-dynamodb');
const { TEST_ENV, awsError, useFixedClock } = require('../../helpers/api-harness');
const { TABLES } = require('../../../src/config/dynamodb');

const { handler } = require('../../../services/identity-post-confirmation/handler');

const ddbMock = mockClient(DynamoDBDocumentClient);
useFixedClock();
const NOW = '2026-12-01T03:00:00.000Z';
const SUB = '00000000-0000-4000-8000-000000000001';
const EMAIL = 'walker@example.com';

const eventOf = (triggerSource, userAttributes) => ({
  version: '1',
  region: 'ap-northeast-2',
  userPoolId: 'ap-northeast-2_test',
  userName: SUB,
  triggerSource,
  callerContext: { awsSdkVersion: 'aws-sdk-js-3', clientId: 'client' },
  request: { userAttributes },
  response: {},
});
const confirmed = (attributes = {}) =>
  eventOf('PostConfirmation_ConfirmSignUp', {
    sub: SUB,
    email: EMAIL,
    email_verified: 'false',
    nickname: '산책러',
    'cognito:user_status': 'CONFIRMED',
    ...attributes,
  });
const puts = () => ddbMock.commandCalls(PutCommand).map((c) => c.args[0].input);

beforeEach(() => {
  ddbMock.reset();
  ddbMock.onAnyCommand().rejects(new Error('테스트에 등록하지 않은 DynamoDB 호출'));
});

test('테스트 환경 변수의 USER 테이블을 쓴다', () => {
  expect(TABLES.USER).toBe(TEST_ENV.USER_TABLE_NAME);
});

test('가입 확인이면 Cognito 신원으로 기본 설정의 프로필을 조건부로 만들고 이벤트를 그대로 돌려준다', async () => {
  ddbMock.on(PutCommand).resolves({});
  const event = confirmed();

  await expect(handler(event)).resolves.toBe(event);

  expect(puts()).toEqual([
    {
      TableName: TABLES.USER,
      Item: {
        user_id: SUB,
        sort_key: 'USER_INFO_ITEM',
        email: EMAIL,
        nickname: '산책러',
        is_active: true,
        created_at: NOW,
        updated_at: NOW,
        deleted_at: null,
        language: 'ko',
        distance_unit: 'km',
        is_dark_mode_enabled: false,
        allow_location_storage: false,
      },
      ConditionExpression: 'attribute_not_exists(user_id)',
    },
  ]);
});

test('닉네임이 빈 문자열이면 null로 저장한다(가입 API가 빈 닉네임을 ""로 Cognito에 넣는다)', async () => {
  ddbMock.on(PutCommand).resolves({});
  await handler(confirmed({ nickname: '' }));
  expect(puts()[0].Item.nickname).toBeNull();
});

test('재호출(이미 프로필 있음)이면 덮어쓰지 않고 성공한다 (멱등)', async () => {
  ddbMock
    .on(PutCommand)
    .rejects(awsError('ConditionalCheckFailedException', 'The conditional request failed'));
  ddbMock.on(GetCommand).resolves({
    Item: { user_id: SUB, sort_key: 'USER_INFO_ITEM', email: EMAIL, language: 'en' },
  });
  const event = confirmed();
  await expect(handler(event)).resolves.toBe(event);
  expect(ddbMock.commandCalls(GetCommand)[0].args[0].input).toMatchObject({
    ConsistentRead: true,
  });
});

test('비밀번호 재설정 확인에도 불리는 트리거지만 프로필은 만들지 않는다', async () => {
  const event = eventOf('PostConfirmation_ConfirmForgotPassword', { sub: SUB, email: EMAIL });
  await expect(handler(event)).resolves.toBe(event);
  expect(ddbMock.calls()).toHaveLength(0);
});

test('저장이 실패하면 예외를 던진다(Cognito 확인은 남고 보정 경로가 메운다, #70)', async () => {
  ddbMock.on(PutCommand).rejects(new Error('저장 실패'));
  await expect(handler(confirmed())).rejects.toThrow('저장 실패');
});

test('신원(sub)이 없으면 저장하지 않고 실패한다', async () => {
  await expect(handler(confirmed({ sub: undefined }))).rejects.toThrow('no sub or email');
  expect(ddbMock.calls()).toHaveLength(0);
});
