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

test('#49 DynamoWalkLog는 record·getStats를 제공한다(recordOnce는 #57)', () => {
  const { DynamoWalkLog } = require('data-access/adapters/dynamo/DynamoWalkLog');
  const store = new DynamoWalkLog({ client: {}, tableName: 't' });
  expect(assertImplements('WalkLog', store, ['record', 'getStats'])).toBe(store);
});
