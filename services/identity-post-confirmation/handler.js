/**
 * #58 · D11(P3 2절, DEPLOYMENT_VIEW identity-post-confirmation): Cognito Post-Confirmation 트리거.
 * 가입 확인 직후 Cognito가 이 함수를 부르고, 함수는 프로필을 만든다. 권한은 USER_TABLE 조건부 Put과
 * 조건 충돌 때 기존 행을 읽는 Get뿐이다(SR2).
 *
 * 같은 트리거가 비밀번호 재설정 확인(PostConfirmation_ConfirmForgotPassword)에도 불리므로 가입 확인일 때만 만든다.
 * Cognito 트리거는 받은 이벤트를 그대로 돌려줘야 한다.
 */
const { DynamoUserProfileStore } = require('data-access/adapters/dynamo/DynamoUserProfileStore');
const { logger } = require('../../src/utils/logger');
const { docClient, TABLES } = require('../../src/config/dynamodb');
const {
  makeCreateProfileOnConfirmation,
} = require('./application/createProfileOnConfirmation');

const CONFIRM_SIGN_UP = 'PostConfirmation_ConfirmSignUp';

exports.handler = async (event) => {
  if (event?.triggerSource !== CONFIRM_SIGN_UP) {
    logger.info(`Post-confirmation skipped: ${event?.triggerSource}`);
    return event;
  }
  const attributes = event.request?.userAttributes ?? {};
  const identity = {
    userId: attributes.sub,
    email: attributes.email,
    nickname: attributes.nickname,
  };
  try {
    await makeCreateProfileOnConfirmation({
      userProfileStore: new DynamoUserProfileStore({ client: docClient, tableName: TABLES.USER }),
    })(identity);
    logger.info(`Profile created on sign-up confirmation: ${identity.userId}`);
  } catch (err) {
    // #28: 로거가 객체 인자를 빠뜨려도 원인이 남도록 메시지에 넣는다.
    logger.error(`Post-confirmation profile creation failed: ${identity.userId} ${err.message}`);
    throw err;
  }
  return event;
};
