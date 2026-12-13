/** #49. 유스케이스가 기록 시각을 정할 때 쓰는 기본 시계. 테스트는 now를 주입한다. */
const systemNow = () => new Date().toISOString();
module.exports = { systemNow };
