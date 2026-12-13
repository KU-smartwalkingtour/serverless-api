/** #55 · D13. 최근 본 코스 기록 시각. 테스트는 유스케이스에 now를 넣어 고정한다. */
const systemNow = () => new Date().toISOString();

module.exports = { systemNow };
