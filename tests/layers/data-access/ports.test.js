/** PORT_CONTRACTS.md 1절 · #115. 조립할 때 포트 누락을 발견한다. */
const { PORTS, assertImplements } = require('data-access/ports');

test.each([
  'CourseStore',
  'GpxStore',
  'UserCourseStore',
  'WalkLog',
  'UserProfileStore',
  'SafetyCache',
  'UserLocationStore',
  'AuthTokenStore',
  'PasswordCredentialStore',
])('%s 메모리 구현은 모든 메서드를 제공한다', (name) => {
  const className = 'InMemory' + name;
  const Store = require('data-access/adapters/memory/' + className)[className];
  const store = new Store();
  expect(assertImplements(name, store)).toBe(store);
  expect(() => assertImplements(name, {})).toThrow(PORTS[name][0]);
});

test('부분 구현은 명시한 계약만 검사하고 포트 밖의 메서드는 거부한다', () => {
  const reader = { search: jest.fn(), write: jest.fn() };
  expect(assertImplements('CourseStore', reader, ['search'])).toBe(reader);
  expect(() => assertImplements('CourseStore', reader)).toThrow('findById');
  expect(() => assertImplements('CourseStore', reader, ['write'])).toThrow('write');
});

test.each([
  ['UserCourseStore', 'DynamoUserCourseStore'],
  ['UserProfileStore', 'DynamoUserProfileStore'],
  ['UserLocationStore', 'DynamoUserLocationStore'],
  ['AuthTokenStore', 'DynamoAuthTokenStore'],
  ['PasswordCredentialStore', 'DynamoPasswordCredentialStore'],
])('#49 %s DynamoDB 구현은 모든 메서드를 제공한다', (name, className) => {
  const Store = require('data-access/adapters/dynamo/' + className)[className];
  const store = new Store({ client: {}, tableName: 't' });
  expect(assertImplements(name, store)).toBe(store);
});

test('#57 DynamoWalkLog는 recordOnce·getStats를 모두 제공하고 #49 임시 메서드 record는 없다', () => {
  const { DynamoWalkLog } = require('data-access/adapters/dynamo/DynamoWalkLog');
  const { InMemoryWalkLog } = require('data-access/adapters/memory/InMemoryWalkLog');
  const store = new DynamoWalkLog({ client: {}, tableName: 't', legacyTableName: 'l' });
  expect(assertImplements('WalkLog', store)).toBe(store);
  expect(store.record).toBeUndefined();
  expect(new InMemoryWalkLog().record).toBeUndefined();
});
