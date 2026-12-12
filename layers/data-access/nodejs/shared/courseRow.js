/** PORT_CONTRACTS.md 1절 · #115. 기존 Scan 조건으로만 코스를 판별한다. */
const isCourseRow = (row) => Object.hasOwn(row, 'course_id') && !Object.hasOwn(row, 'PK');

/** 목록은 의료시설과 선택 속성까지 그대로 노출하되 키 구조는 제외한다. */
const courseRow = ({ PK, SK, sort_key, ...row }) => row;

module.exports = { isCourseRow, courseRow };
