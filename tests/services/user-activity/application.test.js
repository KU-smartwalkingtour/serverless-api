/**
 * #49 · QR1.3. user-activity 유스케이스를 메모리 어댑터로 검사한다(AWS 없음).
 * 관심 코스, 최근 코스, 걷기 기록, 위치 저장.
 */
const { InMemoryCourseStore } = require('data-access/adapters/memory/InMemoryCourseStore');
const { InMemoryUserCourseStore } = require('data-access/adapters/memory/InMemoryUserCourseStore');
const { InMemoryWalkLog } = require('data-access/adapters/memory/InMemoryWalkLog');
const {
  InMemoryUserLocationStore,
} = require('data-access/adapters/memory/InMemoryUserLocationStore');
const {
  makeListSavedCourses,
  makeSaveCourse,
  makeUnsaveCourse,
} = require('../../../services/user-activity/application/savedCourses');
const {
  makeListRecentCourses,
  makeRecordRecentCourse,
  makeRemoveRecentCourse,
} = require('../../../services/user-activity/application/recentCourses');
const { makeLogWalk } = require('../../../services/user-activity/application/logWalk');
const {
  makeUpdateCoordinates,
} = require('../../../services/user-activity/application/updateCoordinates');
const { makeGetStats } = require('../../../services/user-activity/application/getStats');
const { ERROR_CODES } = require('../../../src/utils/error');

const USER = 'u';
const at = (minute) => new Date(Date.UTC(2026, 11, 1, 9, minute)).toISOString();
const clock = (...minutes) => {
  const times = minutes.map(at);
  return () => times.shift();
};
const rows = [
  { course_id: 'a', course_name: 'A', course_length: '3.5' },
  { course_id: 'b', course_name: 'B', course_length: null },
  { course_id: 'c', course_name: 'C', MedicalFacility: { name: '병원' } },
];

const setup = () => ({
  courseStore: new InMemoryCourseStore({ rows }),
  userCourseStore: new InMemoryUserCourseStore(),
});

describe('관심 코스', () => {
  test('저장은 처음만 created, 재요청은 created:false이며 최초 저장 시각을 유지한다', async () => {
    const stores = setup();
    const save = makeSaveCourse({ ...stores, now: clock(1, 2) });
    await expect(save({ userId: USER, courseId: 'a' })).resolves.toEqual({
      message: '코스가 성공적으로 저장되었습니다.',
      created: true,
    });
    await expect(save({ userId: USER, courseId: 'a' })).resolves.toEqual({
      message: '코스가 이미 저장되어 있습니다.',
      created: false,
    });
    const list = await makeListSavedCourses(stores)(USER);
    expect(list).toEqual([{ ...rows[0], saved_at: at(1) }]);
  });

  test('없는 코스는 404 COURSE_NOT_FOUND이고 기록을 남기지 않는다', async () => {
    const stores = setup();
    await expect(
      makeSaveCourse({ ...stores, now: clock(1) })({ userId: USER, courseId: 'zzz' }),
    ).rejects.toMatchObject({ code: ERROR_CODES.COURSE_NOT_FOUND, statusCode: 404 });
    await expect(stores.userCourseStore.getCounts({ userId: USER })).resolves.toMatchObject({
      saved_courses_count: 0,
    });
  });

  test('삭제는 처음만 성공하고 이미 없으면 404 RESOURCE_NOT_FOUND', async () => {
    const stores = setup();
    await makeSaveCourse({ ...stores, now: clock(1) })({ userId: USER, courseId: 'a' });
    const unsave = makeUnsaveCourse(stores);
    await expect(unsave({ userId: USER, courseId: 'a' })).resolves.toEqual({
      message: '코스가 성공적으로 삭제되었습니다.',
    });
    await expect(unsave({ userId: USER, courseId: 'a' })).rejects.toMatchObject({
      code: ERROR_CODES.RESOURCE_NOT_FOUND,
      statusCode: 404,
    });
  });

  test('목록: 최신 저장순, 삭제된 코스는 빈 카드 없이 빼고 기록과 개수는 유지한다', async () => {
    const stores = setup();
    for (const [minute, courseId] of [
      [1, 'a'],
      [2, 'b'],
      [3, 'c'],
    ]) {
      await stores.userCourseStore.save({ userId: USER, courseId, savedAt: at(minute) });
    }
    stores.courseStore.rows.delete('b');

    const list = await makeListSavedCourses(stores)(USER);

    expect(list.map((card) => [card.course_id, card.saved_at])).toEqual([
      ['c', at(3)],
      ['a', at(1)],
    ]);
    // 코스 값은 원본 그대로(문자열 길이, 의료시설)다.
    expect(list[0].MedicalFacility).toEqual({ name: '병원' });
    expect(list[1].course_length).toBe('3.5');
    await expect(stores.userCourseStore.getCounts({ userId: USER })).resolves.toMatchObject({
      saved_courses_count: 3,
    });
  });

  test('목록: 여러 페이지의 기록을 모두 읽는다', async () => {
    const stores = setup();
    for (const [minute, courseId] of [
      [1, 'a'],
      [2, 'b'],
      [3, 'c'],
    ]) {
      await stores.userCourseStore.save({ userId: USER, courseId, savedAt: at(minute) });
    }
    const listSaved = stores.userCourseStore.listSaved.bind(stores.userCourseStore);
    const calls = [];
    stores.userCourseStore.listSaved = (query) => {
      calls.push(query);
      return listSaved({ ...query, limit: 1 });
    };
    const list = await makeListSavedCourses(stores)(USER);
    expect(list.map((card) => card.course_id)).toEqual(['c', 'b', 'a']);
    expect(calls).toHaveLength(3);
  });

  test('목록: 코스 조회가 실패하면 일부만 반환하지 않고 실패를 전파한다', async () => {
    const stores = setup();
    await stores.userCourseStore.save({ userId: USER, courseId: 'a', savedAt: at(1) });
    const failure = new Error('일시적 장애');
    stores.courseStore.findByIds = async () => {
      throw failure;
    };
    await expect(makeListSavedCourses(stores)(USER)).rejects.toBe(failure);
  });

  test('기록이 없으면 코스 저장소를 부르지 않고 빈 목록이다', async () => {
    const stores = setup();
    stores.courseStore.findByIds = jest.fn();
    await expect(makeListSavedCourses(stores)(USER)).resolves.toEqual([]);
    expect(stores.courseStore.findByIds).not.toHaveBeenCalled();
  });
});

describe('최근 본 코스', () => {
  test('처음은 created와 이번 시각, 다시 보면 최초 조회 시각을 유지하고 마지막 시각만 바꾼다', async () => {
    const stores = setup();
    const record = makeRecordRecentCourse({ ...stores, now: clock(1, 5) });
    await expect(record({ userId: USER, courseId: 'a' })).resolves.toEqual({
      created: true,
      recent: { course_id: 'a', viewed_at: at(1), updated_at: at(1) },
      message: '코스가 성공적으로 추가되었습니다.',
    });
    await expect(record({ userId: USER, courseId: 'a' })).resolves.toEqual({
      created: false,
      recent: { course_id: 'a', viewed_at: at(1), updated_at: at(5) },
      message: '이미 목록에 있는 코스를 업데이트했습니다.',
    });
  });

  test('뒤늦게 도착한 과거 요청은 저장된 더 늦은 시각을 그대로 돌려주고 목록을 다시 읽지 않는다', async () => {
    const stores = setup();
    await makeRecordRecentCourse({ ...stores, now: clock(9) })({ userId: USER, courseId: 'a' });
    stores.userCourseStore.listRecent = jest.fn();
    const late = await makeRecordRecentCourse({ ...stores, now: clock(3) })({
      userId: USER,
      courseId: 'a',
    });
    expect(late.recent).toEqual({ course_id: 'a', viewed_at: at(9), updated_at: at(9) });
    expect(stores.userCourseStore.listRecent).not.toHaveBeenCalled();
  });

  test('없는 코스는 404 COURSE_NOT_FOUND', async () => {
    await expect(
      makeRecordRecentCourse({ ...setup(), now: clock(1) })({ userId: USER, courseId: 'zzz' }),
    ).rejects.toMatchObject({ code: ERROR_CODES.COURSE_NOT_FOUND, statusCode: 404 });
  });

  test('목록은 최근 갱신순 최대 50개, 삭제된 코스는 뺀다', async () => {
    const stores = setup();
    for (let i = 0; i < 52; i += 1) {
      stores.courseStore.rows.set(`x${i}`, { course_id: `x${i}` });
      await stores.userCourseStore.recordRecent({
        userId: USER,
        courseId: `x${i}`,
        viewedAt: new Date(Date.UTC(2026, 11, 1, 0, i)).toISOString(),
      });
    }
    stores.courseStore.rows.delete('x51');
    const list = await makeListRecentCourses(stores)(USER);
    expect(list).toHaveLength(49);
    expect(list[0].course_id).toBe('x50');
    expect(list[0]).toEqual({
      course_id: 'x50',
      viewed_at: '2026-12-01T00:50:00.000Z',
      updated_at: '2026-12-01T00:50:00.000Z',
    });
  });

  test('삭제는 처음만 성공하고 이미 없으면 404, 관심 코스에는 영향이 없다', async () => {
    const stores = setup();
    await stores.userCourseStore.save({ userId: USER, courseId: 'a', savedAt: at(0) });
    await stores.userCourseStore.recordRecent({ userId: USER, courseId: 'a', viewedAt: at(1) });
    const remove = makeRemoveRecentCourse(stores);
    await expect(remove({ userId: USER, courseId: 'a' })).resolves.toEqual({
      message: '코스가 성공적으로 삭제되었습니다.',
    });
    await expect(remove({ userId: USER, courseId: 'a' })).rejects.toMatchObject({
      statusCode: 404,
    });
    await expect(stores.userCourseStore.getCounts({ userId: USER })).resolves.toEqual({
      saved_courses_count: 1,
      recent_courses_count: 0,
    });
  });
});

describe('걷기 기록과 위치', () => {
  const activityStores = () => {
    const activities = new Map();
    return {
      activities,
      walkLog: new InMemoryWalkLog({ activities }),
      userLocationStore: new InMemoryUserLocationStore({ activities }),
    };
  };

  test('키 없이 보낸 걷기는 서버 키로 매번 한 번씩 누적하고 idempotent:false를 돌려준다(과도기)', async () => {
    const { walkLog } = activityStores();
    const ids = ['server:1', 'server:2'];
    const logWalk = makeLogWalk({ walkLog, now: clock(1, 2), newRequestId: () => ids.shift() });
    await expect(logWalk({ userId: USER, distanceKm: 3.2 })).resolves.toEqual({
      body: { message: '걷기 거리가 성공적으로 기록되었습니다.', new_total: 3.2 },
      idempotent: false,
    });
    await expect(logWalk({ userId: USER, distanceKm: 1.3 })).resolves.toMatchObject({
      body: { new_total: 4.5 },
    });
    await expect(makeGetStats({ walkLog })(USER)).resolves.toEqual({
      user_id: USER,
      total_walk_distance_km: 4.5,
      updated_at: at(2),
    });
  });

  test('같은 키로 다시 보내면 한 번만 누적하고 처음 응답을 돌려준다(D10)', async () => {
    const { walkLog } = activityStores();
    const logWalk = makeLogWalk({ walkLog, now: clock(1, 2, 3) });
    const first = await logWalk({ userId: USER, distanceKm: 2, requestId: 'k' });
    expect(first).toEqual({
      body: { message: '걷기 거리가 성공적으로 기록되었습니다.', new_total: 2 },
      idempotent: true,
    });
    await expect(logWalk({ userId: USER, distanceKm: 2, requestId: 'k' })).resolves.toEqual(first);
    await expect(logWalk({ userId: USER, distanceKm: 9, requestId: 'k' })).rejects.toMatchObject({
      name: 'ConflictError',
    });
    await expect(makeGetStats({ walkLog })(USER)).resolves.toMatchObject({
      total_walk_distance_km: 2,
      updated_at: at(1),
    });
  });

  test('위치만 저장한 사용자는 0 km이고 이후 걷기 기록은 0에서 시작하며 위치 행을 건드리지 않는다', async () => {
    const { walkLog, userLocationStore, activities } = activityStores();
    await expect(
      makeUpdateCoordinates({ userLocationStore, now: clock(1) })({
        userId: USER,
        latitude: 37.5,
        longitude: 127.1,
      }),
    ).resolves.toEqual({ message: '위치가 성공적으로 업데이트되었습니다.' });
    await expect(makeGetStats({ walkLog })(USER)).resolves.toEqual({
      user_id: USER,
      total_walk_distance_km: 0,
      updated_at: at(1),
    });
    await expect(
      makeLogWalk({ walkLog, now: clock(2) })({ userId: USER, distanceKm: 2, requestId: 'k' }),
    ).resolves.toMatchObject({ body: { new_total: 2 } });
    expect(activities.get(USER)).toMatchObject({ latitude: 37.5, updated_at: at(1) });
    expect(activities.get(USER)).not.toHaveProperty('total_walk_distance_km');
  });

  test.each([-1, 'abc', null])(
    '손상된 누적값(%j)은 통계·기록 모두 오류이고 0으로 덮어쓰지 않는다',
    async (total) => {
      const { walkLog, activities } = activityStores();
      activities.set(USER, { user_id: USER, total_walk_distance_km: total, updated_at: at(0) });
      await expect(makeGetStats({ walkLog })(USER)).rejects.toMatchObject({
        name: 'DataIntegrityError',
      });
      await expect(
        makeLogWalk({ walkLog, now: clock(1) })({ userId: USER, distanceKm: 1 }),
      ).rejects.toMatchObject({ name: 'DataIntegrityError' });
      expect(activities.get(USER).total_walk_distance_km).toBe(total);
    },
  );
});
