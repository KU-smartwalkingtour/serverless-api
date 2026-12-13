/** #48 · D6, P1 2절. 코스 상세 조회 유스케이스. CourseStore 포트에만 의존한다. */
const { ServerError, ERROR_CODES } = require('../../../src/utils/error');
const { toCourseDetail } = require('../domain/courseDetail');

const makeGetCourseDetail =
  ({ courseStore }) =>
  async (courseId) => {
    const course = await courseStore.findById(courseId);
    if (!course) throw new ServerError(ERROR_CODES.COURSE_NOT_FOUND, 404);
    return toCourseDetail(course);
  };

module.exports = { makeGetCourseDetail };
