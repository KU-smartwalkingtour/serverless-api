/** PORT_CONTRACTS.md 1절 · #44 · #115. 코스를 식별할 수 있는 ID는 비어 있지 않은 문자열이다. */
const isCourseId = (id) => typeof id === 'string' && id.length > 0;

/** 기존 Scan 조건(course_id 있음, PK 없음)에 식별 가능한 course_id 검사를 더한다. */
const isCourseRow = (row) => row != null && isCourseId(row.course_id) && !Object.hasOwn(row, 'PK');

/** 목록은 의료시설과 선택 속성까지 그대로 노출하되 키 구조는 제외한다. */
const courseRow = ({ PK, SK, sort_key, ...row }) => row;

/** 식별할 수 없는 ID를 버리고 처음 나온 순서대로 중복을 없앤다. */
const uniqueCourseIds = (ids = []) => [...new Set(ids.filter(isCourseId))];

module.exports = { isCourseId, isCourseRow, courseRow, uniqueCourseIds };
