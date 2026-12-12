/** PORT_CONTRACTS.md 1절 · #115. 조립할 때 포트 누락을 발견한다. */
const { PORTS, assertImplements } = require('../../../layers/data-access/nodejs/ports');

test.each([
  'CourseStore',
  'GpxStore',
  'UserCourseStore',
  'WalkLog',
  'UserProfileStore',
  'SafetyCache',
])('%s 메모리 구현은 모든 메서드를 제공한다', (name) => {
  const className = 'InMemory' + name;
  const Store = require('../../../layers/data-access/nodejs/adapters/memory/' + className)[
    className
  ];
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
