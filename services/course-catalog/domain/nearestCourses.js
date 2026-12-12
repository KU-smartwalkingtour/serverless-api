/** #116 · P1 2절, PORT_CONTRACTS 1절. */
function getDistance(lat1, lon1, lat2, lon2) {
  if (!lat1 || !lon1 || !lat2 || !lon2) return 999999;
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

function nearestCourses(rows, lat, lon, limit) {
  const courses = [...rows];
  // 기존 getAllCourses처럼 좌표나 제한이 0 또는 NaN이면 해당 연산을 건너뛴다.
  if (lat && lon) {
    courses.sort(
      (a, b) =>
        getDistance(lat, lon, a.start_lat, a.start_lon) -
        getDistance(lat, lon, b.start_lat, b.start_lon),
    );
  }
  return limit ? courses.slice(0, limit) : courses;
}
module.exports = { nearestCourses };
