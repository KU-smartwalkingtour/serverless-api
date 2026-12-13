/**
 * #55 · D13 (ADR 0001). 코스 상세·좌표 조회의 최근 본 코스 기록.
 * PUT /user/courses/recent-courses/{courseId}와 같은 UserCourseStore.recordRecent로 남긴다.
 * 조회 응답에는 기록 시각이 필요 없으므로 returnRecord:false로 조건부 쓰기 한 번만 한다(GetItem 없음).
 * 비로그인(userId 없음)은 기록하지 않는다. 쓰기 실패는 숨기지 않고 그대로 전파한다.
 */
const recordView = async ({ userCourseStore, now }, { userId, courseId }) => {
  if (!userId) return;
  await userCourseStore.recordRecent({ userId, courseId, viewedAt: now(), returnRecord: false });
};

module.exports = { recordView };
