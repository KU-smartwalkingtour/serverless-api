/**
 * #49 · P1 4절. 개인 기록(UserCourseStore)과 코스 내용(CourseStore)을 합친다.
 * - 코스를 한 번에 조회하고 기록 순서를 유지한다.
 * - 조회가 끝났는데 코스가 없으면(삭제된 코스) 그 기록은 응답에서 뺀다. 기록 자체는 지우지 않는다.
 * - 조회가 실패하면(findByIds가 던짐) 일부만 반환하지 않고 실패를 그대로 전파한다.
 */
const joinCourses = async (courseStore, records, extraOf) => {
  if (records.length === 0) return [];
  const courses = await courseStore.findByIds(records.map((record) => record.course_id));
  const byId = new Map(courses.map((course) => [course.course_id, course]));
  return records
    .filter((record) => byId.has(record.course_id))
    .map((record) => ({ ...byId.get(record.course_id), ...extraOf(record) }));
};

/** 커서가 끝날 때까지 목록 페이지를 모두 읽는다. */
const readAllPages = async (list, query) => {
  const items = [];
  let cursor;
  do {
    const page = await list({ ...query, ...(cursor && { cursor }) });
    items.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor);
  return items;
};

module.exports = { joinCourses, readAllPages };
