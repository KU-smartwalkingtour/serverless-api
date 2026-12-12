/**
 * #49 · P1 4절. 최근 본 코스(UC2.3): 목록·기록·삭제.
 * 의존 포트: CourseStore(findById, findByIds), UserCourseStore(listRecent, recordRecent, removeRecent).
 */
const { ServerError, ERROR_CODES } = require('../../../src/utils/error');
const { systemNow } = require('./clock');
const { joinCourses } = require('./courseCards');

/** 기존 GET /user/courses/recent-courses는 최신 50개만 돌려줬다. */
const RECENT_LIST_LIMIT = 50;

const makeListRecentCourses =
  ({ courseStore, userCourseStore }) =>
  async (userId) => {
    const { items } = await userCourseStore.listRecent({ userId, limit: RECENT_LIST_LIMIT });
    return joinCourses(courseStore, items, ({ viewed_at, updated_at }) => ({
      viewed_at,
      updated_at,
    }));
  };

/**
 * 최근 기록을 남기고, 저장소가 확정한 기록 시각을 돌려준다.
 * created·viewed_at·updated_at은 UserCourseStore.recordRecent의 조건부 쓰기 결과다(목록을 다시 읽어 추측하지 않는다).
 * 기존 응답의 data(USER_COURSE 행 모양)로 바꾸는 일은 핸들러가 한다.
 */
const makeRecordRecentCourse =
  ({ courseStore, userCourseStore, now = systemNow }) =>
  async ({ userId, courseId }) => {
    const course = await courseStore.findById(courseId);
    if (!course) throw new ServerError(ERROR_CODES.COURSE_NOT_FOUND, 404);
    const { created, viewed_at, updated_at } = await userCourseStore.recordRecent({
      userId,
      courseId,
      viewedAt: now(),
    });
    return {
      created,
      recent: { course_id: courseId, viewed_at, updated_at },
      message: created
        ? '코스가 성공적으로 추가되었습니다.'
        : '이미 목록에 있는 코스를 업데이트했습니다.',
    };
  };

const makeRemoveRecentCourse =
  ({ userCourseStore }) =>
  async ({ userId, courseId }) => {
    const { removed } = await userCourseStore.removeRecent({ userId, courseId });
    if (!removed) throw new ServerError(ERROR_CODES.RESOURCE_NOT_FOUND, 404);
    return { message: '코스가 성공적으로 삭제되었습니다.' };
  };

module.exports = {
  RECENT_LIST_LIMIT,
  makeListRecentCourses,
  makeRecordRecentCourse,
  makeRemoveRecentCourse,
};
