/**
 * #41: 메모리 구현에 포트 계약 테스트를 돌린다.
 *
 * 각 describe*Contract는 "구현(하네스)을 만들어 주는 함수"를 받는다. #44, #46, #47 등에서
 * DynamoDB 구현을 만들면 같은 함수에 DynamoDB 하네스(aws-sdk-client-mock 또는 DynamoDB Local)를
 * 넣고, 지원하는 능력을 supports로 밝히면 같은 계약과 DynamoDB 전용 검사를 함께 돌린다.
 *
 *   describeCourseStoreContract('DynamoCourseStore', makeDynamoHarness, {
 *     supports: ['paging', 'batchGetLimit', 'unprocessedKeys'],
 *   });
 *
 * 메모리 구현은 supports를 비워 두므로 "[DynamoDB 전용]" 검사는 skipped로 표시된다.
 * AWS 자원에는 접근하지 않는다(QR1.3).
 */
const { describeCourseStoreContract } = require('./courseStore.contract');
const { describeGpxStoreContract } = require('./gpxStore.contract');
const { InMemoryCourseStore } = require('./memory/InMemoryCourseStore');
const { InMemoryGpxStore } = require('./memory/InMemoryGpxStore');
const { InMemorySafetyCache } = require('./memory/InMemorySafetyCache');
const { InMemoryUserCourseStore } = require('./memory/InMemoryUserCourseStore');
const { InMemoryUserProfileStore } = require('./memory/InMemoryUserProfileStore');
const { InMemoryWalkLog } = require('./memory/InMemoryWalkLog');
const { describeSafetyCacheContract } = require('./safetyCache.contract');
const { describeUserCourseStoreContract } = require('./userCourseStore.contract');
const { describeUserProfileStoreContract } = require('./userProfileStore.contract');
const { describeWalkLogContract } = require('./walkLog.contract');

describeCourseStoreContract('InMemoryCourseStore', ({ rows }) => ({
  store: new InMemoryCourseStore({ rows }),
}));

describeGpxStoreContract('InMemoryGpxStore', ({ files }) => ({
  store: new InMemoryGpxStore({ files }),
}));

describeUserCourseStoreContract('InMemoryUserCourseStore', () => ({
  store: new InMemoryUserCourseStore(),
}));

describeWalkLogContract('InMemoryWalkLog', () => ({
  store: new InMemoryWalkLog(),
}));

describeUserProfileStoreContract('InMemoryUserProfileStore', () => ({
  store: new InMemoryUserProfileStore(),
}));

describeSafetyCacheContract('InMemorySafetyCache', ({ now }) => {
  const store = new InMemorySafetyCache({ now });
  return { store, inspect: { isStored: (key) => store.isStored(key) } };
});
