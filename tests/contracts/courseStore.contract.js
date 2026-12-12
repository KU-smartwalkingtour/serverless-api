/**
 * CourseStore 포트 계약 (PORT_CONTRACTS.md 1절, P1_HEXAGONAL.md 3절).
 *
 * 포트:
 *   findById(id)            → Course | null
 *   findByIds(ids)          → Course[]          (중복 제거, 100개 초과는 나눠 읽고, 없는 ID는 생략)
 *   search({ difficulty? }) → Course[]   (모든 페이지를 읽음. 정렬·개수 제한은 유스케이스)
 *
 * #115 코스 목록과 동일한 저장 행을 반환하고 구조 전용 키만 제외한다.
 * #44 course_id가 비어 있지 않은 문자열이 아닌 행(식별할 수 없는 행)은 세 조회 모두 반환하지 않는다.
 * 미처리 키가 재시도 뒤에도 남으면 거부한다. 조회를 마친 뒤 없는 ID만 생략한다. 세 조회 모두 읽기 전용이다.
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

  testForDynamo,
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

const { courseItem } = require('../fixtures/courses');

const manyRows = (count) => Array.from({ length: count }, (_, i) => courseRow(i + 1));

const byId = (a, b) => a.course_id.localeCompare(b.course_id);

const sortedIds = (courses) => courses.map((course) => course.course_id).sort();

function describeCourseStoreContract(name, makeHarness, adapter) {
  describe(`CourseStore 계약: ${name}`, () => {
    const setup = useHarness(makeHarness);

    describe('findById', () => {
      test('목록과 같은 코스 행을 의료시설 원본까지 그대로 반환한다', async () => {
        const { store } = await setup({ rows: [courseItem()] });
        expect(await store.findById(courseItem().course_id)).toEqual(courseItem());
      });

      test('세 조회 모두 PK가 있는 행은 제외하고 SK와 sort_key를 노출하지 않는다', async () => {
        const row = courseItem();
        const { store } = await setup({
          rows: [
            { ...row, SK: 'key', sort_key: 'key' },
            { course_id: 'other', PK: 'user' },
          ],
        });
        expect(await store.findById('other')).toBeNull();
        expect(await store.findById(row.course_id)).toEqual(row);
        expect(await store.findByIds([row.course_id, 'other'])).toEqual([row]);
        expect(await store.search()).toEqual([row]);
      });

      test.each(['12.5', '모름', null])(
        '세 조회 모두 course_length=%j와 누락된 선택 속성을 그대로 유지한다',
        async (course_length) => {
          const row = { course_id: 'one', course_length };
          const { store } = await setup({ rows: [row] });
          expect(await store.findById('one')).toEqual(row);
          expect(await store.findByIds(['one'])).toEqual([row]);
          expect(await store.search()).toEqual([row]);
        },
      );

      test.each([undefined, null, '', 7])('식별할 수 없는 ID %j는 null을 반환한다', async (id) => {
        const { store } = await setup({ rows: manyRows(3) });
        await expect(store.findById(id)).resolves.toBeNull();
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
        expect(courses).toEqual(expect.arrayContaining([courseRow(1), courseRow(3)]));
      });

      test('중복 ID는 한 번만 읽어 한 건만 반환한다', async () => {
        const { store } = await setup({ rows: manyRows(3) });

        const courses = await store.findByIds(['course_002', 'course_001', 'course_002']);

        expect(sortedIds(courses)).toEqual(['course_001', 'course_002']);
      });

      test('중복을 포함한 250개 ID(고유 200개)도 누락·중복 없이 반환한다', async () => {
        const rows = manyRows(200);
        const ids = rows.map((row) => row.course_id);
        const { store } = await setup({ rows });

        const courses = await store.findByIds([...ids, ...ids.slice(0, 50)]);

        expect(sortedIds(courses)).toEqual([...ids].sort());
      });

      test('식별할 수 없는 ID(빈 문자열, 문자열 아님)는 오류 없이 생략한다', async () => {
        const { store } = await setup({ rows: manyRows(2) });

        const courses = await store.findByIds(['course_001', '', null, undefined, 7]);

        expect(courses).toEqual([courseRow(1)]);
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

      testForDynamo(adapter)(
        `${DYNAMO_ONLY} 100개 초과 분할: BatchGet 한 번에 100개를 넘는 키를 보내지 않는다`,
        async () => {
          const rows = manyRows(250);
          const { store, inspect } = await setup({ rows });

          await store.findByIds(rows.map((row) => row.course_id));

          const maxKeys = inspect.maxKeysPerBatchGet();
          expect(maxKeys).toBeGreaterThan(0);
          expect(maxKeys).toBeLessThanOrEqual(100);
        },
      );

      testForDynamo(adapter)(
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

      testForDynamo(adapter)(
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

      testForDynamo(adapter)(
        `${DYNAMO_ONLY} 미처리 키 소진은 거부하지만 처리가 끝난 없는 ID는 생략으로 끝난다`,
        async () => {
          const rows = manyRows(3);
          const ids = ['course_001', 'no_such_course', 'course_003'];
          const exhausted = await setup({
            rows,
            simulate: { unprocessedKeys: { ids: ['no_such_course'], times: Infinity } },
          });
          await expect(exhausted.store.findByIds(ids)).rejects.toThrow();

          const recovered = await setup({
            rows,
            simulate: { unprocessedKeys: { ids: ['no_such_course'], times: 1 } },
          });
          expect(sortedIds(await recovered.store.findByIds(ids))).toEqual([
            'course_001',
            'course_003',
          ]);
        },
      );
    });

    describe('읽기 전용', () => {
      test('세 조회의 결과를 고쳐도 저장된 코스는 바뀌지 않는다', async () => {
        const { store } = await setup({ rows: [courseItem()] });
        const id = courseItem().course_id;

        const results = [
          await store.findById(id),
          ...(await store.findByIds([id])),
          ...(await store.search({})),
        ];
        for (const course of results) {
          course.course_name = '변경';
          course.MedicalFacility.name = '변경';
        }

        expect(await store.findById(id)).toEqual(courseItem());
        expect(await store.findByIds([id])).toEqual([courseItem()]);
        expect(await store.search({})).toEqual([courseItem()]);
      });
    });

    describe('search', () => {
      test('모든 페이지 읽기: 저장된 코스 250개를 빠짐없이 반환한다', async () => {
        const rows = manyRows(250);
        const { store } = await setup({ rows });

        const courses = await store.search({});

        expect(sortedIds(courses)).toEqual(rows.map((row) => row.course_id).sort());
      });

      testForDynamo(adapter)(
        `${DYNAMO_ONLY} 모든 페이지 읽기: 응답이 여러 페이지(LastEvaluatedKey)로 나뉘어도 끝까지 읽는다`,
        async () => {
          const rows = manyRows(30);
          const { store, inspect } = await setup({ rows, simulate: { pageSize: 7 } });

          const courses = await store.search({});

          expect(sortedIds(courses)).toEqual(rows.map((row) => row.course_id).sort());
          expect(inspect.pagesRead()).toBeGreaterThan(1);
        },
      );

      test('difficulty를 주면 그 난이도의 코스만 반환한다', async () => {
        const rows = manyRows(9);
        const { store } = await setup({ rows });

        const courses = await store.search({ difficulty: '중' });

        const expected = rows.filter((row) => row.course_difficulty === '중');
        expect(sortedIds(courses)).toEqual(expected.map((row) => row.course_id).sort());
        expect(courses.every((course) => course.course_difficulty === '중')).toBe(true);
      });

      test('검색 결과는 의료시설과 그 밖의 저장 속성을 유지한다', async () => {
        const row = { ...courseItem(), distance_to_closest_medical_facility_km: '1.2' };
        const { store } = await setup({ rows: [row] });
        expect(await store.search({})).toEqual([row]);
      });

      test('식별할 수 없는 행(course_id 누락·빈 문자열·문자열 아님)은 결과에 넣지 않는다', async () => {
        const { store } = await setup({
          rows: [
            ...manyRows(2),
            { course_name: 'course_id 없음' },
            { course_id: '', course_name: '빈 ID' },
            { course_id: 42, course_name: '숫자 ID' },
          ],
        });

        const courses = await store.search({});
        expect([...courses].sort(byId)).toEqual([courseRow(1), courseRow(2)]);
        expect(await store.findById('')).toBeNull();
        expect(await store.findById(42)).toBeNull();
      });

      test('코스가 아닌 항목(PK가 있는 사용자 기록 항목)은 결과에 넣지 않는다', async () => {
        const userRecord = {
          PK: 'USER#someone',
          SK: 'SAVED#course_001',
          course_id: 'user_record_course',
          saved_at: '2026-12-01T00:00:00.000Z',
        };
        const { store } = await setup({ rows: [...manyRows(2), userRecord] });

        const courses = await store.search({});

        expect(sortedIds(courses)).toEqual(['course_001', 'course_002']);
      });
    });
  });
}

module.exports = { describeCourseStoreContract, courseRow };
