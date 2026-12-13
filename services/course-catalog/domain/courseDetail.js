/**
 * #48 · P1 2절. 코스 상세 화면용 변환.
 * 기존 getCourseDetail과 같이 MedicalFacility가 있을 때만 medical_facility_info로 가공하고
 * 원래 의료시설 속성 세 개를 뺀다. 다른 속성은 바꾸지 않는다.
 */

const toEmergencyRoomOpen = (value) => (value === '1' ? true : value === '2' ? false : null);

const toOperatingHours = (facility) => ({
  mon_start: facility.time_mon_start,
  mon_end: facility.time_mon_end,
  tue_start: facility.time_tue_start,
  tue_end: facility.time_tue_end,
  wed_start: facility.time_wed_start,
  wed_end: facility.time_wed_end,
  thu_start: facility.time_thu_start,
  thu_end: facility.time_thu_end,
  fri_start: facility.time_fri_start,
  fri_end: facility.time_fri_end,
  sat_start: facility.time_sat_start,
  sat_end: facility.time_sat_end,
  sun_start: facility.time_sun_start,
  sun_end: facility.time_sun_end,
  hol_start: facility.time_hol_start,
  hol_end: facility.time_hol_end,
});

/** @param {object} course CourseStore.findById가 돌려준 코스 행 */
function toCourseDetail(course) {
  if (!course.MedicalFacility) return course;

  const {
    MedicalFacility: facility,
    closest_medical_facility_hpid: _hpid,
    distance_to_closest_medical_facility_km: distanceKm,
    ...rest
  } = course;

  return {
    ...rest,
    medical_facility_info: {
      name: facility.name,
      address: facility.address,
      tel_main: facility.tel_main,
      emergency_room_open: toEmergencyRoomOpen(facility.emergency_room_open),
      tel_emergency: facility.tel_emergency,
      operating_hours: toOperatingHours(facility),
      distance_from_course_km: distanceKm,
    },
  };
}

module.exports = { toCourseDetail };
