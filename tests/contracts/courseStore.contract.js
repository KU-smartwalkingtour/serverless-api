/**
 * CourseStore 포트 계약 (PORT_CONTRACTS.md 1절, P1_HEXAGONAL.md 3절).
 *
 * 포트:
 *   findById(id)            → Course | null
 *   findByIds(ids)          → Course[]          (100개 초과는 나눠 읽고, 없는 ID는 생략)
 *   search({ difficulty? }) → CourseSummary[]   (모든 페이지를 읽음. 정렬·개수 제한은 유스케이스)
 *
 * Course·CourseSummary는 업무 이름(id, name, difficulty, lengthKm, start 등)만 쓴다.
 * course_id, course_length, PK/SK 같은 저장 속성은 밖으로 내보내지 않는다.
 *
 * 하네스: makeHarness({ rows, simulate }) → { store, inspect?, cleanup? }
 *   rows     COURSE_DATA 항목 모양(저장 속성 이름)의 배열. 하네스가 저장소에 미리 넣는다.
 *   simulate 아래 능력을 지원하는 구현에만 넘긴다.
 *
 * 능력(DynamoDB 구현에서만 의미 있는 검사):
 *   'paging'          simulate.pageSize: Scan/Query 한 응답의 항목 수 제한. inspect.pagesRead(): 읽은 페이지 수
 *   'batchGetLimit'   inspect.maxKeysPerBatchGet(): BatchGet 한 번에 보낸 키 수의 최댓값
 *   'unprocessedKeys' simulate.unprocessedKeys: { ids, times } 해당 키를 times번 미처리로 돌려줌
 */
const {
  DYNAMO_ONLY,
  findStorageStyleKeys,
  testIfSupports,
  useHarness,
} = require('./support/contract');

const courseRow = (n, overrides = {}) => ({
  course_id: `course_${String(n).padStart(3, '0')}`,
  course_name: `테스트 코스 ${n}`,
  provider: 'seoultrail',
  course_length: 3 + (n % 10),
  course_duration: 60 + n,
  course_difficulty: ['하', '중', '상'][n % 3],
  start_lat: 37.5 + n / 1000,
  start_lon: 127.0 + n / 1000,
  thumbnail_url: `https://example.com/course_${n}.jpg`,
  ...overrides,
});

const rowWithMedicalFacility = () =>
  courseRow(1, {
    course_id: 'seoultrail_1',
    course_name: '수락·불암산코스',
    course_length: 18.6,
    course_difficulty: '상',
    start_lat: 37.6872,
    start_lon: 127.0464,
    MedicalFacility: {
      name: '테스트병원',
      address: '서울특별시 노원구 테스트로 1',
      tel_main: '02-000-0000',
      emergency_room_open: '1',
      tel_emergency: '02-000-0001',
      time_mon_start: '0900',
      time_mon_end: '1800',
    },
    closest_medical_facility_hpid: 'TEST0001',
    distance_to_closest_medical_facility_km: 1.2,
  });

const manyRows = (count) => Array.from({ length: count }, (_, i) => courseRow(i + 1));

const sortedIds = (courses) => courses.map((course) => course.id).sort();

function describeCourseStoreContract(name, makeHarness, { supports = [] } = {}) {
  describe(`CourseStore 계약: ${name}`, () => {
    const setup = useHarness(makeHarness);

    describe('findById', () => {
      test('DB 속성을 도메인 객체로 변환: 있는 ID는 업무 이름(id, name, difficulty, lengthKm, start)의 Course로 반환한다', async () => {
        const { store } = await setup({ rows: [rowWithMedicalFacility()] });

        const course = await store.findById('seoultrail_1');

        expect(course).toMatchObject({
          id: 'seoultrail_1',
          name: '수락·불암산코스',
          difficulty: '상',
          lengthKm: 18.6,
          start: { lat: 37.6872, lon: 127.0464 },
        });
      });

      test('DB 속성을 도메인 객체로 변환: 저장 속성 이름(course_id, course_length, PK, SK 등)을 중첩 객체까지 노출하지 않는다', async () => {
        const { store } = await setup({ rows: [rowWithMedicalFacility()] });

        const course = await store.findById('seoultrail_1');

        expect(findStorageStyleKeys(course)).toEqual([]);
      });

      test('DB 속성을 도메인 객체로 변환: 숫자 문자열로 저장된 거리도 km 숫자로 바꾼다', async () => {
        const { store } = await setup({ rows: [courseRow(7, { course_length: '12.5' })] });

        const course = await store.findById('course_007');

        expect(course.lengthKm).toBe(12.5);
      });

      test('DB 속성을 도메인 객체로 변환: 읽을 때 검사해 거리가 숫자가 아닌 항목은 DataIntegrityError로 거부한다', async () => {
        const { store } = await setup({ rows: [courseRow(8, { course_length: '모름' })] });

        await expect(store.findById('course_008')).rejects.toMatchObject({
          name: 'DataIntegrityError',
        });
      });

      test('없는 ID는 null을 반환한다', async () => {
        const { store } = await setup({ rows: manyRows(3) });

        await expect(store.findById('no_such_course')).resolves.toBeNull();
      });
    });

    describe('findByIds', () => {
      test('있는 ID의 Course만 반환하고 없는 ID는 생략한다', async () => {
        const { store } = await setup({ rows: manyRows(3) });

        const courses = await store.findByIds(['course_001', 'no_such_course', 'course_003']);

        expect(sortedIds(courses)).toEqual(['course_001', 'course_003']);
        expect(courses.every((course) => findStorageStyleKeys(course).length === 0)).toBe(true);
      });

      test('빈 ID 목록은 빈 배열을 반환한다', async () => {
        const { store } = await setup({ rows: manyRows(3) });

        await expect(store.findByIds([])).resolves.toEqual([]);
      });

      test('100개 초과 분할: 250개 ID를 한 번에 요청해도 누락 없이 반환한다', async () => {
        const rows = manyRows(250);
        const { store } = await setup({ rows });

        const courses = await store.findByIds(rows.map((row) => row.course_id));

        expect(courses).toHaveLength(250);
        expect(sortedIds(courses)).toEqual(rows.map((row) => row.course_id).sort());
      });

      testIfSupports(supports, 'batchGetLimit')(
        `${DYNAMO_ONLY} 100개 초과 분할: BatchGet 한 번에 100개를 넘는 키를 보내지 않는다`,
        async () => {
          const rows = manyRows(250);
          const { store, inspect } = await setup({ rows });

          await store.findByIds(rows.map((row) => row.course_id));

          expect(inspect.maxKeysPerBatchGet()).toBeLessThanOrEqual(100);
        },
      );

      testIfSupports(supports, 'unprocessedKeys')(
        `${DYNAMO_ONLY} 100개 초과 분할: 미처리 키(UnprocessedKeys)는 다시 요청해 누락 없이 반환한다`,
        async () => {
          const rows = manyRows(150);
          const { store } = await setup({
            rows,
            simulate: { unprocessedKeys: { ids: ['course_010', 'course_120'], times: 2 } },
          });

          const courses = await store.findByIds(rows.map((row) => row.course_id));

          expect(sortedIds(courses)).toEqual(rows.map((row) => row.course_id).sort());
        },
      );

      testIfSupports(supports, 'unprocessedKeys')(
        `${DYNAMO_ONLY} 100개 초과 분할: 재시도 후에도 남은 미처리 키는 정상 완료로 숨기지 않고 거부한다`,
        async () => {
          const rows = manyRows(150);
          const { store } = await setup({
            rows,
            simulate: { unprocessedKeys: { ids: ['course_010'], times: Infinity } },
          });

          await expect(store.findByIds(rows.map((row) => row.course_id))).rejects.toThrow();
        },
      );
    });

    describe('search', () => {
      test('모든 페이지 읽기: 저장된 코스 250개를 빠짐없이 반환한다', async () => {
        const rows = manyRows(250);
        const { store } = await setup({ rows });

        const summaries = await store.search({});

        expect(sortedIds(summaries)).toEqual(rows.map((row) => row.course_id).sort());
      });

      testIfSupports(supports, 'paging')(
        `${DYNAMO_ONLY} 모든 페이지 읽기: 응답이 여러 페이지(LastEvaluatedKey)로 나뉘어도 끝까지 읽는다`,
        async () => {
          const rows = manyRows(30);
          const { store, inspect } = await setup({ rows, simulate: { pageSize: 7 } });

          const summaries = await store.search({});

          expect(sortedIds(summaries)).toEqual(rows.map((row) => row.course_id).sort());
          expect(inspect.pagesRead()).toBeGreaterThan(1);
        },
      );

      test('difficulty를 주면 그 난이도의 코스만 반환한다', async () => {
        const rows = manyRows(9);
        const { store } = await setup({ rows });

        const summaries = await store.search({ difficulty: '중' });

        const expected = rows.filter((row) => row.course_difficulty === '중');
        expect(sortedIds(summaries)).toEqual(expected.map((row) => row.course_id).sort());
        expect(summaries.every((summary) => summary.difficulty === '중')).toBe(true);
      });

      test('DB 속성을 도메인 객체로 변환: CourseSummary는 업무 이름만 쓰고 요약에 필요한 속성만 담는다(의료시설 원본 제외)', async () => {
        const { store } = await setup({ rows: [rowWithMedicalFacility()] });

        const [summary] = await store.search({});

        expect(summary).toMatchObject({
          id: 'seoultrail_1',
          difficulty: '상',
          lengthKm: 18.6,
          start: { lat: 37.6872, lon: 127.0464 },
        });
        expect(findStorageStyleKeys(summary)).toEqual([]);
        expect(summary).not.toHaveProperty('medicalFacility');
      });

      test('코스가 아닌 항목(PK가 있는 사용자 기록 항목)은 결과에 넣지 않는다', async () => {
        const userRecord = {
          PK: 'USER#someone',
          SK: 'SAVED#course_001',
          course_id: 'user_record_course',
          saved_at: '2026-12-01T00:00:00.000Z',
        };
        const { store } = await setup({ rows: [...manyRows(2), userRecord] });

        const summaries = await store.search({});

        expect(sortedIds(summaries)).toEqual(['course_001', 'course_002']);
      });
    });
  });
}

module.exports = { describeCourseStoreContract, courseRow };
