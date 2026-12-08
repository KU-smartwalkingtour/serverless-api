const { logger } = require('../utils/logger');
const { ServerError, ERROR_CODES } = require('../utils/error');
const { getCourseDetail, getAllCourses } = require('./courseService');
const { getCourseCoordinates } = require('../utils/course/course-gpx');

async function getHomeCourses(query) {
  const { lat, lon, n } = query;

  if (!lat || !lon || !n) {
    throw new ServerError(ERROR_CODES.INVALID_QUERY_PARAMS, 400);
  }

  logger.info(`Home courses request: lat=${lat}, lon=${lon}, n=${n}`);

  const courses = await getAllCourses({
    lat: parseFloat(lat),
    lon: parseFloat(lon),
    limit: parseInt(n),
    sortBy: 'distance',
  });

  return courses;
}

async function getCourseList(query) {
  const { lat, lon, n, sortBy, difficulty } = query;

  if (!lat || !lon || !n) {
    throw new ServerError(ERROR_CODES.INVALID_QUERY_PARAMS, 400);
  }

  logger.info(
    `Course list request: lat=${lat}, lon=${lon}, n=${n}, sortBy=${sortBy}, difficulty=${difficulty}`
  );

  const courses = await getAllCourses({
    lat: parseFloat(lat),
    lon: parseFloat(lon),
    limit: parseInt(n),
    sortBy,
    difficulty,
  });

  return courses;
}

// userId: 최근 본 코스 기록은 UserCourseStore.recordRecent로 옮길 예정이라(#55) 인자를 유지한다.
// 코스 조회는 COURSE_DATA를 읽기만 한다(#37, F1).
async function getCourse(courseId, userId) {
  logger.info(`Course detail request: courseId=${courseId}`);

  const courseData = await getCourseDetail(courseId);

  if (!courseData) {
    throw new ServerError(ERROR_CODES.COURSE_NOT_FOUND, 404);
  }

  return courseData;
}

// userId: getCourse와 같은 이유로 유지한다(#55).
async function getCoordinates(courseId, userId) {
  if (!courseId) {
    throw new ServerError(ERROR_CODES.INVALID_QUERY_PARAMS, 400);
  }

  logger.info(`Course coordinates request: courseId=${courseId}`);

  const coordinates = await getCourseCoordinates(courseId);

  if (!coordinates) {
    throw new ServerError(ERROR_CODES.COURSE_NOT_FOUND, 404);
  }

  return coordinates;
}

module.exports = {
  getHomeCourses,
  getCourseList,
  getCourse,
  getCoordinates,
};
