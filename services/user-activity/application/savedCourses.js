/**
 * #49 · P1 4절. 관심 코스(UC2.2): 목록·저장·삭제.
 * 의존 포트: CourseStore(findById, findByIds), UserCourseStore(listSaved, save, remove).
 * 상태 코드는 핸들러가 created로 정한다(201/200). 없는 저장 기록 삭제는 404다.
 */
const { ServerError, ERROR_CODES } = require('../../../src/utils/error');
const { systemNow } = require('./clock');
const { joinCourses, readAllPages } = require('./courseCards');

const makeListSavedCourses =
  ({ courseStore, userCourseStore }) =>
  async (userId) => {
    const records = await readAllPages((query) => userCourseStore.listSaved(query), { userId });
    return joinCourses(courseStore, records, ({ saved_at }) => ({ saved_at }));
  };

const makeSaveCourse =
  ({ courseStore, userCourseStore, now = systemNow }) =>
  async ({ userId, courseId }) => {
    const course = await courseStore.findById(courseId);
    if (!course) throw new ServerError(ERROR_CODES.COURSE_NOT_FOUND, 404);
    const { created } = await userCourseStore.save({ userId, courseId, savedAt: now() });
    return created
      ? { message: '코스가 성공적으로 저장되었습니다.', created: true }
      : { message: '코스가 이미 저장되어 있습니다.', created: false };
  };

const makeUnsaveCourse =
  ({ userCourseStore }) =>
  async ({ userId, courseId }) => {
    const { removed } = await userCourseStore.remove({ userId, courseId });
    if (!removed) throw new ServerError(ERROR_CODES.RESOURCE_NOT_FOUND, 404);
    return { message: '코스가 성공적으로 삭제되었습니다.' };
  };

module.exports = { makeListSavedCourses, makeSaveCourse, makeUnsaveCourse };
