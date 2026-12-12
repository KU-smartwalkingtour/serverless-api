/** PORT_CONTRACTS.md 1절 · #115 */
/**
 * CourseStore의 가장 단순한 메모리 구현. 계약 테스트와 유스케이스 단위 테스트용이다.
 *
 * COURSE_DATA 항목 모양(저장 속성 이름) 그대로 보관하고, 읽을 때 도메인 객체로 바꾼다.
 * 그래야 "DB 속성을 도메인 객체로 변환·검사" 계약을 메모리 구현도 같은 방식으로 지킨다.
 * 런타임 CourseStore는 읽기 전용이므로 데이터는 생성자로만 넣는다.
 */
const { DataIntegrityError } = require('../../shared/errors');

const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun', 'hol'];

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

const toEmergencyRoomOpen = (code) => {
  if (code === '1') return true;
  if (code === '2') return false;
  return null;
};

const toMedicalFacility = (row) => {
  const facility = row.MedicalFacility;
  if (!facility) {
    return null;
  }
  const operatingHours = Object.fromEntries(
    DAYS.map((day) => [
      day,
      { start: facility[`time_${day}_start`] ?? null, end: facility[`time_${day}_end`] ?? null },
    ]),
  );
  return {
    name: facility.name ?? null,
    address: facility.address ?? null,
    telMain: facility.tel_main ?? null,
    telEmergency: facility.tel_emergency ?? null,
    emergencyRoomOpen: toEmergencyRoomOpen(facility.emergency_room_open),
    operatingHours,
    distanceFromCourseKm: toOptionalNumber(
      row.distance_to_closest_medical_facility_km,
      'distance_to_closest_medical_facility_km',
      row.course_id,
    ),
  };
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

const toCourse = (row) => ({ ...toSummary(row), medicalFacility: toMedicalFacility(row) });

class InMemoryCourseStore {
  /** @param {{ rows?: object[] }} options rows: COURSE_DATA 항목 모양의 배열 */
  constructor({ rows = [] } = {}) {
    this.rows = new Map(rows.map((row) => [row.course_id, structuredClone(row)]));
  }

  async findById(id) {
    const row = this.rows.get(id);
    return row && isCourseRow(row) ? toCourse(row) : null;
  }

  async findByIds(ids) {
    return ids
      .map((id) => this.rows.get(id))
      .filter((row) => row && isCourseRow(row))
      .map(toCourse);
  }

  async search({ difficulty } = {}) {
    return [...this.rows.values()]
      .filter(isCourseRow)
      .filter((row) => difficulty === undefined || row.course_difficulty === difficulty)
      .map(toSummary);
  }
}

module.exports = { InMemoryCourseStore };
