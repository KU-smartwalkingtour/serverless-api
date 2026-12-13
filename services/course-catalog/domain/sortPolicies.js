/**
 * #48 · D8, P1 2절. 코스 목록 정렬 정책(OCP).
 *
 * 정렬 기준을 추가할 때는 sortPolicies에 항목 하나만 넣는다. 유스케이스(searchCourses)는 바꾸지 않는다.
 * 정책은 요청 문맥({ lat, lon })을 받아 비교 함수를 돌려주고, 적용할 수 없으면 null을 돌려준다.
 * 코스 행의 값은 바꾸지 않고 비교할 때만 해석한다(course_length 문자열·null 보존).
 */
const { getDistance } = require('./distance');

/** 난이도 하·중·상 순위. 알 수 없는 난이도는 0으로 맨 앞에 둔다(기존 동작). */
const DIFFICULTY_RANK = Object.freeze({ 하: 1, 중: 2, 상: 3 });

const sortPolicies = Object.freeze({
  /** 출발점이 가까운 순. 요청 좌표가 없거나 0이면 정렬하지 않는다. */
  distance: ({ lat, lon }) =>
    lat && lon
      ? (a, b) =>
          getDistance(lat, lon, a.start_lat, a.start_lon) -
          getDistance(lat, lon, b.start_lat, b.start_lon)
      : null,

  /** 길이가 긴 순. 숫자로 해석할 수 없는 길이는 0km로 비교한다. */
  length: () => (a, b) =>
    (parseFloat(b.course_length) || 0) - (parseFloat(a.course_length) || 0),

  /** 난이도 하·중·상 순. */
  difficulty: () => (a, b) =>
    (DIFFICULTY_RANK[a.course_difficulty] || 0) - (DIFFICULTY_RANK[b.course_difficulty] || 0),
});

/** sortBy가 없거나 알 수 없는 값이면 기본 정책을 쓴다. */
const DEFAULT_SORT = 'distance';

/**
 * 정책에 따라 새 배열로 정렬한다. 적용할 수 없는 정책이면 원래 순서를 유지한다.
 * @param {object[]} courses
 * @param {{ sortBy?: string, lat?: number, lon?: number }} options
 * @param {Record<string, Function>} [policies] 테스트에서 정책 표를 바꿔 끼울 때만 넘긴다
 */
function sortCourses(courses, { sortBy, ...context } = {}, policies = sortPolicies) {
  const policy = Object.hasOwn(policies, sortBy ?? '')
    ? policies[sortBy]
    : policies[DEFAULT_SORT];
  const compare = policy(context);
  return compare ? [...courses].sort(compare) : [...courses];
}

module.exports = { sortPolicies, sortCourses, DEFAULT_SORT, DIFFICULTY_RANK };
