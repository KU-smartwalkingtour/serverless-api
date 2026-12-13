/** #48 · P1 2절. 출발점까지의 거리(km). 기존 getAllCourses의 하버사인 계산을 그대로 옮겼다. */

/** 좌표가 없거나 0이면 거리를 계산할 수 없는 코스로 보고 거리순 목록 뒤로 보낸다(기존 동작). */
const UNKNOWN_DISTANCE_KM = 999999;

function getDistance(lat1, lon1, lat2, lon2) {
  if (!lat1 || !lon1 || !lat2 || !lon2) return UNKNOWN_DISTANCE_KM;
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

module.exports = { getDistance, UNKNOWN_DISTANCE_KM };
