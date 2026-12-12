/** PORT_CONTRACTS.md 1절 · #115 */
/**
 * CourseStore의 가장 단순한 메모리 구현. 계약 테스트와 유스케이스 단위 테스트용이다.
 *
 * COURSE_DATA 항목 모양(저장 속성 이름) 그대로 보관하고, 읽을 때 도메인 객체로 바꾼다.
 * 그래야 "DB 속성을 도메인 객체로 변환·검사" 계약을 메모리 구현도 같은 방식으로 지킨다.
 * 런타임 CourseStore는 읽기 전용이므로 데이터는 생성자로만 넣는다.
 */
const { isCourseRow, toOptionalNumber, toSummary } = require('../../shared/courseSummary');

const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun', 'hol'];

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
