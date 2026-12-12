/** #116 · P1 2절, PORT_CONTRACTS 1절. */
const { ServerError, ERROR_CODES } = require('../../../src/utils/error');

const { nearestCourses } = require('../domain/nearestCourses');
const makeGetHomeCourses =
  ({ courseStore }) =>
  async ({ lat, lon, n }) => {
    if (!lat || !lon || !n) throw new ServerError(ERROR_CODES.INVALID_QUERY_PARAMS, 400);
    return nearestCourses(
      await courseStore.search({}),
      parseFloat(lat),
      parseFloat(lon),
      parseInt(n),
    );
  };
module.exports = { makeGetHomeCourses };
