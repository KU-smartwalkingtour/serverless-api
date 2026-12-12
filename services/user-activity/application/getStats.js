/** #116 · P1 2절, PORT_CONTRACTS 1절. */
const makeGetStats =
  ({ walkLog }) =>
  (userId) =>
    walkLog.getStats(userId);
module.exports = { makeGetStats };
