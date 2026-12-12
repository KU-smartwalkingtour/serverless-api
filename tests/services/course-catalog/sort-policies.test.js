/**
 * #48 · D8, QR1.1. 정렬 정책은 sortPolicies 항목으로만 늘린다.
 * 마지막 테스트는 "정렬 기준 하나 추가" 실험이다. 정책 표에 항목만 더하고 searchCourses는 그대로 쓴다.
 */
const {
  sortPolicies,
  sortCourses,
  DEFAULT_SORT,
} = require('../../../services/course-catalog/domain/sortPolicies');

const SORT_POLICIES = '../../../services/course-catalog/domain/sortPolicies';
const SEARCH_COURSES = '../../../services/course-catalog/application/searchCourses';
const rows = [
  { course_id: 'a', course_duration: 30, start_lat: 37.6, start_lon: 127 },
  { course_id: 'b', course_duration: 90, start_lat: 37.5, start_lon: 127 },
  { course_id: 'c', course_duration: 60 },
];
const ids = (list) => list.map((row) => row.course_id);

test('기존 정렬 기준 세 개와 기본값 거리순을 제공한다', () => {
  expect(Object.keys(sortPolicies).sort()).toEqual(['difficulty', 'distance', 'length']);
  expect(DEFAULT_SORT).toBe('distance');
  expect(Object.isFrozen(sortPolicies)).toBe(true);
});

test('정렬은 새 배열을 돌려주고 입력 배열의 순서를 바꾸지 않는다', () => {
  const input = [...rows];
  const sorted = sortCourses(input, { sortBy: 'distance', lat: 37.5, lon: 127 });
  expect(ids(sorted)).toEqual(['b', 'a', 'c']);
  expect(ids(input)).toEqual(['a', 'b', 'c']);
});

test('정렬 기준을 추가해도 searchCourses는 바뀌지 않는다 (sortPolicies 항목만 추가)', async () => {
  await jest.isolateModulesAsync(async () => {
    jest.doMock(SORT_POLICIES, () => {
      const actual = jest.requireActual(SORT_POLICIES);
      // 새 정렬 기준: 소요 시간이 짧은 순. 실험에서 바뀌는 곳은 정책 표 한 줄뿐이다.
      const policies = Object.freeze({
        ...actual.sortPolicies,
        duration: () => (a, b) => a.course_duration - b.course_duration,
      });
      return {
        ...actual,
        sortPolicies: policies,
        sortCourses: (courses, options) => actual.sortCourses(courses, options, policies),
      };
    });
    const { InMemoryCourseStore } = require('data-access/adapters/memory/InMemoryCourseStore');
    const { makeSearchCourses } = require(SEARCH_COURSES);
    const search = makeSearchCourses({ courseStore: new InMemoryCourseStore({ rows }) });

    expect(ids(await search({ lat: '37.5', lon: '127', n: '3', sortBy: 'duration' }))).toEqual([
      'a',
      'c',
      'b',
    ]);
  });
});
