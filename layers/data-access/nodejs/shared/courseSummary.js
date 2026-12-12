/** PORT_CONTRACTS.md 1절 · #115. 두 저장소에서 같은 코스 속성 검사와 변환을 적용한다. */
const { DataIntegrityError } = require('./errors');

const isCourseRow = (row) => typeof row.course_id === 'string' && row.PK === undefined;

const toNumber = (value, field, courseId) => {
  const number = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (typeof number !== 'number' || !Number.isFinite(number)) {
    throw new DataIntegrityError(`course ${courseId}: ${field} is not a number`);
  }
  return number;
};

const toOptionalNumber = (value, field, courseId) =>
  value === undefined || value === null ? null : toNumber(value, field, courseId);

const toStart = (row) => {
  const lat = toOptionalNumber(row.start_lat, 'start_lat', row.course_id);
  const lon = toOptionalNumber(row.start_lon, 'start_lon', row.course_id);
  return lat === null || lon === null ? null : { lat, lon };
};

const toSummary = (row) => {
  if (typeof row.course_difficulty !== 'string') {
    throw new DataIntegrityError(`course ${row.course_id}: course_difficulty is missing`);
  }
  return {
    id: row.course_id,
    name: row.course_name ?? null,
    provider: row.provider ?? null,
    difficulty: row.course_difficulty,
    lengthKm: toNumber(row.course_length, 'course_length', row.course_id),
    durationMin: toOptionalNumber(row.course_duration, 'course_duration', row.course_id),
    start: toStart(row),
    thumbnailUrl: row.thumbnail_url ?? null,
  };
};

module.exports = { isCourseRow, toOptionalNumber, toSummary };
