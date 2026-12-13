/**
 * #48 · D6, D8, QR1.3. 코스 탐색·상세·경로 유스케이스를 메모리 어댑터로 AWS 없이 검증한다.
 */
const { InMemoryCourseStore } = require('data-access/adapters/memory/InMemoryCourseStore');
const {
  InMemoryUserCourseStore,
} = require('data-access/adapters/memory/InMemoryUserCourseStore');
const {
  makeListRecentCourses,
} = require('../../../services/user-activity/application/recentCourses');
const { makeSearchCourses } = require('../../../services/course-catalog/application/searchCourses');
const {
  makeGetHomeCourses,
} = require('../../../services/course-catalog/application/getHomeCourses');
const {
  makeGetCourseDetail,
} = require('../../../services/course-catalog/application/getCourseDetail');
const {
  makeGetCourseRoute,
} = require('../../../services/course-catalog/application/getCourseRoute');
const { ERROR_CODES } = require('../../../src/utils/error');
const { COURSE_ID, courseItem, courseList } = require('../../fixtures/api');

const HERE = { lat: '37.5407', lon: '127.0793' };
const ids = (rows) => rows.map((row) => row.course_id);

/** 정렬 기준마다 순서가 달라지도록 고른 코스 행. 길이는 숫자·문자열·null·해석 불가 값을 섞었다. */
const rows = [
  { course_id: 'unknown', course_difficulty: '?', course_length: null },
  { course_id: 'far', course_difficulty: '상', course_length: '3.5', start_lat: 38, start_lon: 127 },
  { course_id: 'near', course_difficulty: '하', course_length: 12, start_lat: 37.55, start_lon: 127.08 },
  { course_id: 'mid', course_difficulty: '중', course_length: 'x', start_lat: 37.7, start_lon: 127 },
];
const store = () => new InMemoryCourseStore({ rows });

describe('searchCourses', () => {
  test.each([
    [{}, 'lat'],
    [{ lat: '37' }, 'lon'],
    [{ lat: '37', lon: '127' }, 'n'],
  ])('필수 쿼리가 없으면 400 INVALID_QUERY_PARAMS (%j, %s 누락)', async (query) => {
    await expect(makeSearchCourses({ courseStore: store() })(query)).rejects.toMatchObject({
      code: ERROR_CODES.INVALID_QUERY_PARAMS,
      statusCode: 400,
    });
  });

  test('sortBy가 없거나 알 수 없으면 거리순이고, 좌표가 없는 코스는 뒤에 둔다', async () => {
    const search = makeSearchCourses({ courseStore: store() });
    const expected = ['near', 'mid', 'far', 'unknown'];
    expect(ids(await search({ ...HERE, n: '10' }))).toEqual(expected);
    expect(ids(await search({ ...HERE, n: '10', sortBy: 'nope' }))).toEqual(expected);
    expect(ids(await search({ ...HERE, n: '10', sortBy: 'constructor' }))).toEqual(expected);
  });

  test('길이순은 긴 순서이고 해석할 수 없는 길이는 0km로 비교하되 값은 바꾸지 않는다', async () => {
    const result = await makeSearchCourses({ courseStore: store() })({
      ...HERE,
      n: '10',
      sortBy: 'length',
    });
    expect(ids(result)).toEqual(['near', 'far', 'unknown', 'mid']);
    expect(result.map((row) => row.course_length)).toEqual([12, '3.5', null, 'x']);
  });

  test('난이도순은 하·중·상이고 알 수 없는 난이도는 맨 앞이다', async () => {
    const result = await makeSearchCourses({ courseStore: store() })({
      ...HERE,
      n: '10',
      sortBy: 'difficulty',
    });
    expect(ids(result)).toEqual(['unknown', 'near', 'mid', 'far']);
  });

  test('난이도 필터 후 정렬하고 마지막에 개수를 자른다', async () => {
    const search = makeSearchCourses({ courseStore: store() });
    expect(ids(await search({ ...HERE, n: '1', difficulty: '상' }))).toEqual(['far']);
    // 저장 순서상 앞의 두 행만 정렬하면 near를 놓친다.
    expect(ids(await search({ ...HERE, n: '2' }))).toEqual(['near', 'mid']);
  });

  test('거리순인데 좌표가 0이거나 개수가 0이면 기존처럼 정렬·제한을 건너뛴다', async () => {
    const search = makeSearchCourses({ courseStore: store() });
    expect(ids(await search({ lat: '0', lon: '127', n: '0', sortBy: 'distance' }))).toEqual(
      ids(rows),
    );
  });

  test('저장소의 원본 행을 바꾸지 않는다', async () => {
    const courseStore = store();
    await makeSearchCourses({ courseStore })({ ...HERE, n: '1', sortBy: 'length' });
    expect(await courseStore.search()).toEqual(rows);
  });

  test('fixture 코스 목록에서 홈과 목록(거리순)이 같은 결과를 낸다', async () => {
    const courseStore = new InMemoryCourseStore({ rows: courseList() });
    const query = { ...HERE, n: '2' };
    expect(await makeGetHomeCourses({ courseStore })(query)).toEqual(
      await makeSearchCourses({ courseStore })({ ...query, sortBy: 'distance' }),
    );
  });

  test('홈은 sortBy·difficulty 쿼리를 무시하고 항상 거리순이다', async () => {
    const getHome = makeGetHomeCourses({ courseStore: store() });
    expect(ids(await getHome({ ...HERE, n: '10', sortBy: 'length', difficulty: '상' }))).toEqual([
      'near',
      'mid',
      'far',
      'unknown',
    ]);
  });
});

describe('getCourseDetail', () => {
  test('없는 코스는 404 COURSE_NOT_FOUND', async () => {
    await expect(
      makeGetCourseDetail({ courseStore: store() })('no_such_course'),
    ).rejects.toMatchObject({ code: ERROR_CODES.COURSE_NOT_FOUND, statusCode: 404 });
  });

  test('의료시설이 없으면 코스 행을 그대로 돌려준다', async () => {
    await expect(makeGetCourseDetail({ courseStore: store() })('far')).resolves.toEqual(rows[1]);
  });

  test('의료시설은 medical_facility_info로 가공하고 원래 속성 세 개를 뺀다', async () => {
    const item = {
      ...courseItem(),
      closest_medical_facility_hpid: 'H1',
      distance_to_closest_medical_facility_km: 1.2,
    };
    item.MedicalFacility.emergency_room_open = '2';
    const courseStore = new InMemoryCourseStore({ rows: [item] });
    const detail = await makeGetCourseDetail({ courseStore })(COURSE_ID);

    expect(detail).not.toHaveProperty('MedicalFacility');
    expect(detail).not.toHaveProperty('closest_medical_facility_hpid');
    expect(detail).not.toHaveProperty('distance_to_closest_medical_facility_km');
    expect(detail.medical_facility_info).toMatchObject({
      name: '테스트병원',
      emergency_room_open: false,
      distance_from_course_km: 1.2,
      operating_hours: { mon_start: '0900', mon_end: '1800', tue_start: undefined },
    });
    expect(detail.course_length).toBe(item.course_length);
  });

  test.each([
    ['1', true],
    ['2', false],
    ['9', null],
    [undefined, null],
  ])('응급실 운영 %s → %s', async (value, expected) => {
    const item = courseItem();
    item.MedicalFacility.emergency_room_open = value;
    const courseStore = new InMemoryCourseStore({ rows: [item] });
    const detail = await makeGetCourseDetail({ courseStore })(COURSE_ID);
    expect(detail.medical_facility_info.emergency_room_open).toBe(expected);
  });
});

describe('getCourseRoute', () => {
  const coordinates = [
    { lat: 37.6872, lon: 127.0464 },
    { lat: 37.688012, lon: 127.047123 },
  ];
  const gpxStore = { getCoordinates: async (id) => (id === COURSE_ID ? coordinates : null) };

  test('좌표를 포트가 준 순서대로 돌려준다', async () => {
    await expect(makeGetCourseRoute({ gpxStore })(COURSE_ID)).resolves.toEqual(coordinates);
  });

  test('경로 파일이 없으면 404 COURSE_NOT_FOUND', async () => {
    await expect(makeGetCourseRoute({ gpxStore })('no_such_course')).rejects.toMatchObject({
      code: ERROR_CODES.COURSE_NOT_FOUND,
      statusCode: 404,
    });
  });

  test('코스 ID가 없으면 400 INVALID_QUERY_PARAMS', async () => {
    await expect(makeGetCourseRoute({ gpxStore })('')).rejects.toMatchObject({
      code: ERROR_CODES.INVALID_QUERY_PARAMS,
      statusCode: 400,
    });
  });

  test('포트의 오류(좌표 손상 등)는 파일 부재로 바꾸지 않고 전파한다', async () => {
    const failure = new Error('DataIntegrityError');
    const broken = { getCoordinates: async () => Promise.reject(failure) };
    await expect(makeGetCourseRoute({ gpxStore: broken })(COURSE_ID)).rejects.toBe(failure);
  });
});

/**
 * #55 · D13 (ADR 0001): 상세·좌표 조회의 최근 본 코스 기록은 UserCourseStore.recordRecent 하나로 남긴다.
 * 응답에 기록 시각이 필요 없으므로 returnRecord:false로 부르고, 쓰기를 기다린 뒤 응답한다.
 */
describe('상세·좌표 조회의 최근 본 코스 기록 (#55)', () => {
  const VIEWED_AT = '2026-12-01T03:00:00.000Z';
  const now = () => VIEWED_AT;
  const coordinates = [
    { lat: 37.6872, lon: 127.0464 },
    { lat: 37.688012, lon: 127.047123 },
  ];
  const gpxStore = { getCoordinates: async (id) => (id === 'far' ? coordinates : null) };

  /** recordRecent 호출을 기록하고, 응답 전에 쓰기가 끝났는지(await) 표시한다. */
  const spyStore = (impl = async () => ({ created: true, updated: true })) => {
    const calls = [];
    const store = {
      settled: false,
      recordRecent: async (input) => {
        calls.push(input);
        const result = await impl(input);
        await new Promise((resolve) => setImmediate(resolve));
        store.settled = true;
        return result;
      },
    };
    return { store, calls };
  };

  const cases = [
    [
      '상세',
      (userCourseStore) =>
        makeGetCourseDetail({ courseStore: store(), userCourseStore, now }),
      rows[1],
    ],
    ['좌표', (userCourseStore) => makeGetCourseRoute({ gpxStore, userCourseStore, now }), coordinates],
  ];

  test.each(cases)(
    '%s: 로그인 사용자는 returnRecord:false로 기록을 기다린 뒤 응답한다',
    async (_label, make, expected) => {
      const { store: userCourseStore, calls } = spyStore();

      await expect(make(userCourseStore)('far', { userId: 'u1' })).resolves.toEqual(expected);

      expect(calls).toEqual([
        { userId: 'u1', courseId: 'far', viewedAt: VIEWED_AT, returnRecord: false },
      ]);
      expect(userCourseStore.settled).toBe(true);
    },
  );

  test.each(cases)('%s: 비로그인은 기록하지 않고 응답한다', async (_label, make, expected) => {
    const { store: userCourseStore, calls } = spyStore();

    await expect(make(userCourseStore)('far')).resolves.toEqual(expected);
    await expect(make(userCourseStore)('far', { userId: null })).resolves.toEqual(expected);
    // 비로그인이면 저장소를 조립하지 않아도(null) 된다.
    await expect(make(null)('far', {})).resolves.toEqual(expected);

    expect(calls).toEqual([]);
  });

  test.each(cases)('%s: 없는 코스는 404이고 기록하지 않는다', async (_label, make) => {
    const { store: userCourseStore, calls } = spyStore();

    await expect(make(userCourseStore)('no_such_course', { userId: 'u1' })).rejects.toMatchObject({
      code: ERROR_CODES.COURSE_NOT_FOUND,
      statusCode: 404,
    });
    expect(calls).toEqual([]);
  });

  test.each(cases)('%s: 기록 실패는 숨기지 않고 그대로 전파한다', async (_label, make) => {
    const failure = new Error('USER_COURSE 쓰기 실패');
    const { store: userCourseStore } = spyStore(async () => Promise.reject(failure));

    await expect(make(userCourseStore)('far', { userId: 'u1' })).rejects.toBe(failure);
  });

  test('좌표 조회는 코스 존재를 GPX로만 판단하고 CourseStore를 읽지 않는다', async () => {
    const { store: userCourseStore, calls } = spyStore();
    const courseStore = { findById: jest.fn() };

    await makeGetCourseRoute({ gpxStore, userCourseStore, now, courseStore })('far', {
      userId: 'u1',
    });

    expect(courseStore.findById).not.toHaveBeenCalled();
    expect(calls).toHaveLength(1);
  });

  test('UserCourseStore를 공유하면 CourseCatalog 조회 기록이 UserActivity 최근 목록에 나타난다', async () => {
    const courseStore = store();
    const userCourseStore = new InMemoryUserCourseStore();
    const at = (minute) => new Date(Date.UTC(2026, 11, 1, 3, minute)).toISOString();

    await makeGetCourseDetail({ courseStore, userCourseStore, now: () => at(1) })('far', {
      userId: 'u1',
    });
    await makeGetCourseRoute({ gpxStore, userCourseStore, now: () => at(5) })('far', {
      userId: 'u1',
    });
    await makeGetCourseDetail({ courseStore, userCourseStore, now: () => at(3) })('near', {
      userId: 'u1',
    });
    // 다른 사용자와 비로그인 조회는 u1 목록에 섞이지 않는다.
    await makeGetCourseDetail({ courseStore, userCourseStore, now: () => at(9) })('mid', {
      userId: 'u2',
    });
    await makeGetCourseDetail({ courseStore, userCourseStore, now: () => at(9) })('unknown');

    const recent = await makeListRecentCourses({ courseStore, userCourseStore })('u1');

    expect(recent.map((row) => [row.course_id, row.viewed_at, row.updated_at])).toEqual([
      ['far', at(1), at(5)],
      ['near', at(3), at(3)],
    ]);
  });
});
