/**
 * #48 · D6, P1 2절. 코스 상세 조회 유스케이스. CourseStore·UserCourseStore 포트에만 의존한다.
 * #55 · D13: 코스가 있을 때만 로그인 사용자의 최근 본 코스를 UserCourseStore.recordRecent로 기록한다.
 */
const { ServerError, ERROR_CODES } = require('../../../src/utils/error');
const { toCourseDetail } = require('../domain/courseDetail');
const { systemNow } = require('./clock');
const { recordView } = require('./recordView');

const makeGetCourseDetail =
  ({ courseStore, userCourseStore, now = systemNow }) =>
  async (courseId, { userId } = {}) => {
    const course = await courseStore.findById(courseId);
    if (!course) throw new ServerError(ERROR_CODES.COURSE_NOT_FOUND, 404);
    await recordView({ userCourseStore, now }, { userId, courseId });
    return toCourseDetail(course);
  };

module.exports = { makeGetCourseDetail };
