/**
 * #48 · D6, P1 2절. 코스 경로 좌표 조회 유스케이스. GpxStore 포트에만 의존한다.
 * 경로 파일이 없으면(null) 기존처럼 404다. 좌표 검증과 파싱은 GpxStore 구현이 맡는다(#45).
 */
const { ServerError, ERROR_CODES } = require('../../../src/utils/error');

const makeGetCourseRoute =
  ({ gpxStore }) =>
  async (courseId) => {
    if (!courseId) throw new ServerError(ERROR_CODES.INVALID_QUERY_PARAMS, 400);
    const coordinates = await gpxStore.getCoordinates(courseId);
    if (!coordinates) throw new ServerError(ERROR_CODES.COURSE_NOT_FOUND, 404);
    return coordinates;
  };

module.exports = { makeGetCourseRoute };
