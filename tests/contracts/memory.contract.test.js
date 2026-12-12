// SafetyCache는 tests/services/safety-info에서 서비스의 두 구현을 함께 검사한다.
const { describeCourseStoreContract } = require('./courseStore.contract');
const { describeGpxStoreContract } = require('./gpxStore.contract');
const { InMemoryCourseStore } = require('./memory/InMemoryCourseStore');
const { InMemoryGpxStore } = require('./memory/InMemoryGpxStore');
const { InMemoryUserCourseStore } = require('./memory/InMemoryUserCourseStore');
const { InMemoryUserProfileStore } = require('./memory/InMemoryUserProfileStore');
const { InMemoryWalkLog } = require('./memory/InMemoryWalkLog');
const { describeUserCourseStoreContract } = require('./userCourseStore.contract');
const { describeUserProfileStoreContract } = require('./userProfileStore.contract');
const { describeWalkLogContract } = require('./walkLog.contract');

describeCourseStoreContract(
  'InMemoryCourseStore',
  ({ rows }) => ({
    store: new InMemoryCourseStore({ rows }),
  }),
  'memory',
);

describeGpxStoreContract('InMemoryGpxStore', ({ files }) => ({
  store: new InMemoryGpxStore({ files }),
}));

describeUserCourseStoreContract(
  'InMemoryUserCourseStore',
  () => ({
    store: new InMemoryUserCourseStore(),
  }),
  'memory',
);

describeWalkLogContract(
  'InMemoryWalkLog',
  () => ({
    store: new InMemoryWalkLog(),
  }),
  'memory',
);

describeUserProfileStoreContract('InMemoryUserProfileStore', () => ({
  store: new InMemoryUserProfileStore(),
}));
