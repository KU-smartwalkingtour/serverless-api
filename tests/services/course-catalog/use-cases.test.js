/**
 * #48 · D6, D8, QR1.3. 코스 탐색·상세·경로 유스케이스를 메모리 어댑터로 AWS 없이 검증한다.
 */
const { InMemoryCourseStore } = require('data-access/adapters/memory/InMemoryCourseStore');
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
