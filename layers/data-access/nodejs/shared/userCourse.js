/** PORT_CONTRACTS.md 1절 · #46. UserCourseStore 두 구현이 함께 쓰는 입력 검사와 커서 형식. */
const { ValidationError } = require('./errors');

const SAVED = 'SAVED#';
const RECENT = 'RECENT#';

const requireId = (name, value) => {
  if (typeof value !== 'string' || value.length === 0) {
    throw new ValidationError(`${name}는 비어 있지 않은 문자열이어야 한다`);
  }
  return value;
};

/**
 * 시각은 해석 가능한 문자열을 받아 Date#toISOString() 형식으로 정규화해 돌려준다.
 * 저장 형식이 하나로 같아야 문자열 비교가 시간 비교와 같아서 DynamoDB 조건식(<)과 GSI 정렬을 그대로 쓸 수 있다.
 */
const requireTimestamp = (name, value) => {
  const time = typeof value === 'string' && value.length > 0 ? Date.parse(value) : NaN;
  if (!Number.isFinite(time)) {
    throw new ValidationError(`${name}는 해석할 수 있는 시각 문자열이어야 한다`);
  }
  return new Date(time).toISOString();
};

const requireLimit = (limit) => {
  if (limit === undefined) return undefined;
  if (!Number.isInteger(limit) || limit < 1) {
    throw new ValidationError('limit은 1 이상의 정수여야 한다');
  }
  return limit;
};

/** 커서는 마지막으로 돌려준 항목의 (기록 시각, 코스 ID)를 base64url로 감싼 불투명 값이다. */
const encodeCursor = ({ at, courseId }) =>
  Buffer.from(JSON.stringify({ at, courseId })).toString('base64url');

const decodeCursor = (cursor) => {
  if (cursor === undefined || cursor === null) return undefined;
  try {
    const { at, courseId } = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    return { at: requireTimestamp('cursor', at), courseId: requireId('cursor', courseId) };
  } catch {
    throw new ValidationError('알 수 없는 커서');
  }
};

module.exports = {
  SAVED,
  RECENT,
  requireId,
  requireTimestamp,
  requireLimit,
  encodeCursor,
  decodeCursor,
};
