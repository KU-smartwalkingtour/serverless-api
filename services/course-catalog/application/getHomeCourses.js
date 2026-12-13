/** #116 · #48 · P1 2절, PORT_CONTRACTS 1절. 홈은 거리순 코스 탐색이다. */
const { makeSearchCourses } = require('./searchCourses');

const makeGetHomeCourses = ({ courseStore }) => {
  const searchCourses = makeSearchCourses({ courseStore });
  return async ({ lat, lon, n } = {}) => searchCourses({ lat, lon, n, sortBy: 'distance' });
};

module.exports = { makeGetHomeCourses };
