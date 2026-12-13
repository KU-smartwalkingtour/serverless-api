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

// #49 추가 포트. 위치와 옛 걷기 누적값은 DynamoDB처럼 한 활동 행(activities)을 함께 쓴다(#57: 새 누적값은 STATS).
const { describeUserActivityPortsContract } = require('./userActivityPorts.contract');
const { InMemoryUserLocationStore } = require('data-access/adapters/memory/InMemoryUserLocationStore');
const { InMemoryAuthTokenStore } = require('data-access/adapters/memory/InMemoryAuthTokenStore');
const {
  InMemoryPasswordCredentialStore,
} = require('data-access/adapters/memory/InMemoryPasswordCredentialStore');

describeUserActivityPortsContract('메모리 구현', () => {
  const activities = new Map();
  const authTokenStore = new InMemoryAuthTokenStore();
  const passwordCredentialStore = new InMemoryPasswordCredentialStore();
  const walkLog = new InMemoryWalkLog({ activities });
  return {
    walkLog,
    userLocationStore: new InMemoryUserLocationStore({ activities }),
    authTokenStore,
    passwordCredentialStore,
    seed: {
      activity: (row) => activities.set(row.user_id, structuredClone(row)),
      stats: (row) => walkLog.stats.set(row.user_id, structuredClone(row)),
      token: (row) => authTokenStore.tokens.push(structuredClone(row)),
      password: (row) =>
        passwordCredentialStore.rows.set(row.user_id, { passwordHash: row.password_hash }),
    },
    inspect: {
      activity: (userId) => activities.get(userId),
      stats: (userId) => walkLog.stats.get(userId),
      tokens: (userId) =>
        authTokenStore.tokensOf(userId).sort((a, b) => a.sort_key.localeCompare(b.sort_key)),
    },
  };
});
