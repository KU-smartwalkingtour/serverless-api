/**
 * #116 · P1 6절, PORT_CONTRACTS 1절. AWS 없이 대표 조회 규칙을 확인한다.
 * #52(D1): 대표 경로 하나씩만 받던 도메인 핸들러 4개가 이제 업무 Route 27개를 모두 받는다.
 * Route별 응답은 tests/api 스냅샷이, Route 배치는 tests/infra/baseline-functions.test.js가 확인한다.
 */
const { InMemoryCourseStore } = require('data-access/adapters/memory/InMemoryCourseStore');
const { InMemoryWalkLog } = require('data-access/adapters/memory/InMemoryWalkLog');
const {
  InMemoryUserProfileStore,
} = require('data-access/adapters/memory/InMemoryUserProfileStore');
const { InMemoryUserCourseStore } = require('data-access/adapters/memory/InMemoryUserCourseStore');
const { makeGetHomeCourses } = require('../../services/course-catalog/application/getHomeCourses');
const { makeGetProfile } = require('../../services/identity/application/getProfile');
const { makeGetStats } = require('../../services/user-activity/application/getStats');
const { ERROR_CODES } = require('../../src/utils/error');

test('홈은 출발점이 가까운 순서로 제한하고 좌표가 없는 코스를 뒤에 둔다', async () => {
  const rows = [
    { course_id: 'missing' },
    { course_id: 'far', start_lat: 38, start_lon: 127 },
    { course_id: 'near', start_lat: 37, start_lon: 127 },
  ];
  const getHome = makeGetHomeCourses({ courseStore: new InMemoryCourseStore({ rows }) });
  const query = { lat: '37', lon: '127' };
  await expect(getHome(query)).rejects.toMatchObject({
    code: ERROR_CODES.INVALID_QUERY_PARAMS,
    statusCode: 400,
  });
  await expect(getHome({ ...query, n: '2' })).resolves.toEqual([rows[2], rows[1]]);
  await expect(getHome({ ...query, n: '0', lat: '0' })).resolves.toEqual(rows);
});

test('활동이 없으면 누적 거리 0과 빈 갱신 시각을 반환한다', async () => {
  const getStats = makeGetStats({ walkLog: new InMemoryWalkLog() });
  await expect(getStats('u')).resolves.toEqual({
    user_id: 'u',
    total_walk_distance_km: 0,
    updated_at: null,
  });
});

test('프로필이 없으면 404, 있으면 해당 사용자의 저장·최근 개수를 합친다', async () => {
  const userProfileStore = new InMemoryUserProfileStore();
  const userCourseStore = new InMemoryUserCourseStore();
  const getProfile = makeGetProfile({ userProfileStore, userCourseStore });
  await expect(getProfile('u')).rejects.toMatchObject({
    code: ERROR_CODES.USER_NOT_FOUND,
    statusCode: 404,
  });
  const profile = await userProfileStore.create({ userId: 'u', nickname: '산책' });
  await userCourseStore.save({ userId: 'u', courseId: 'a', savedAt: '2026-01-01' });
  await userCourseStore.recordRecent({ userId: 'other', courseId: 'b', viewedAt: '2026-01-02' });
  await expect(getProfile('u')).resolves.toEqual({
    ...profile,
    saved_courses_count: 1,
    recent_courses_count: 0,
  });
});

describe('#52 도메인 핸들러는 맡지 않은 routeKey에 AWS 호출 없이 404를 준다', () => {
  const event = (routeKey) => ({
    routeKey,
    requestContext: { authorizer: { jwt: { claims: { sub: 'u' } } } },
  });
  test.each([
    ['course-catalog', 'GET /user/stats'],
    ['user-activity', 'GET /user/profile'],
    ['identity', 'GET /user/stats'],
    ['safety-info', 'GET /courses/home'],
  ])('%s 핸들러에 %s', async (service, routeKey) => {
    const { handler } = require(`../../services/${service}/handler`);
    const res = await handler(event(routeKey));
    expect(res.statusCode).toBe(404);
    expect(JSON.parse(res.body).error.code).toBe(ERROR_CODES.RESOURCE_NOT_FOUND);
  });
});
