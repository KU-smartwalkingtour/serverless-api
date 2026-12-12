/**
 * #48 · D6, D8, P1 2절. 코스 탐색(UC1) 유스케이스. CourseStore 포트에만 의존한다.
 *
 * 난이도로 모은 전체 코스를 정렬한 뒤 마지막에 요청 개수만큼 자른다.
 * 정렬 기준은 domain/sortPolicies가 정하므로 기준을 추가해도 이 파일은 바뀌지 않는다.
 */
const { ServerError, ERROR_CODES } = require('../../../src/utils/error');
const { sortCourses } = require('../domain/sortPolicies');

const makeSearchCourses =
  ({ courseStore }) =>
  async ({ lat, lon, n, sortBy, difficulty } = {}) => {
    if (!lat || !lon || !n) throw new ServerError(ERROR_CODES.INVALID_QUERY_PARAMS, 400);

    const courses = sortCourses(await courseStore.search(difficulty ? { difficulty } : {}), {
      sortBy,
      lat: parseFloat(lat),
      lon: parseFloat(lon),
    });
    // 기존 getAllCourses처럼 개수가 0 또는 NaN이면 자르지 않는다.
    const limit = parseInt(n);
    return limit ? courses.slice(0, limit) : courses;
  };

module.exports = { makeSearchCourses };
