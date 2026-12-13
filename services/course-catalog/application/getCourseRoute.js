/**
 * #48 · D6, P1 2절. 코스 경로 좌표 조회 유스케이스. GpxStore·UserCourseStore 포트에만 의존한다.
 * 경로 파일이 없으면(null) 기존처럼 404다. 좌표 검증과 파싱은 GpxStore 구현이 맡는다(#45).
 * #55 · D13: 좌표를 읽은 뒤에만 로그인 사용자의 최근 본 코스를 기록한다.
 * 코스 존재는 경로 파일로 판단하고 CourseStore를 다시 읽지 않는다.
 */
const { ServerError, ERROR_CODES } = require('../../../src/utils/error');
const { systemNow } = require('./clock');
const { recordView } = require('./recordView');

const makeGetCourseRoute =
  ({ gpxStore, userCourseStore, now = systemNow }) =>
  async (courseId, { userId } = {}) => {
    if (!courseId) throw new ServerError(ERROR_CODES.INVALID_QUERY_PARAMS, 400);
    const coordinates = await gpxStore.getCoordinates(courseId);
    if (!coordinates) throw new ServerError(ERROR_CODES.COURSE_NOT_FOUND, 404);
    await recordView({ userCourseStore, now }, { userId, courseId });
    return coordinates;
  };

module.exports = { makeGetCourseRoute };
