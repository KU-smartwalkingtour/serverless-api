// SafetyCache는 tests/services/safety-info에서 Layer의 두 구현을 함께 검사한다.
const { describeCourseStoreContract } = require('./courseStore.contract');
const { describeGpxStoreContract } = require('./gpxStore.contract');
const { InMemoryCourseStore } = require('data-access/adapters/memory/InMemoryCourseStore');
const { InMemoryGpxStore } = require('data-access/adapters/memory/InMemoryGpxStore');
const { InMemoryUserCourseStore } = require('data-access/adapters/memory/InMemoryUserCourseStore');
const {
  InMemoryUserProfileStore,
} = require('data-access/adapters/memory/InMemoryUserProfileStore');
const { InMemoryWalkLog } = require('data-access/adapters/memory/InMemoryWalkLog');
const { describeUserCourseStoreContract } = require('./userCourseStore.contract');
const { describeUserProfileStoreContract } = require('./userProfileStore.contract');
const { describeWalkLogContract } = require('./walkLog.contract');
const { parseGpxCoordinates } = require('../../src/utils/course/gpx-coordinates');

describeCourseStoreContract(
  'InMemoryCourseStore',
  ({ rows }) => ({
    store: new InMemoryCourseStore({ rows }),
  }),
  'memory',
);

describeGpxStoreContract('InMemoryGpxStore', ({ files }) => ({
  store: new InMemoryGpxStore({ files, parse: parseGpxCoordinates }),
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
