/**
 * UserCourseStore 포트 계약 (PORT_CONTRACTS.md 1절).
 *
 * 포트 (#115, #46):
 *   getCounts({ userId }) → { saved_courses_count, recent_courses_count }
 *   save({ userId, courseId, savedAt })       → { created }  재요청해도 같은 상태(최초 savedAt 유지)
 *   remove({ userId, courseId })              → { removed }  재요청해도 같은 상태(없는 항목도 오류 없음)
 *   recordRecent({ userId, courseId, viewedAt }) → { created, viewed_at, updated_at }
 *                                                사용자·코스별 RECENT 하나. 최초 viewedAt 유지, 최신 updatedAt만 반영.
 *                                                viewed_at·updated_at은 호출 직후 저장된 행의 값이다(#49)
 *   recordRecent({ ..., returnRecord: false })  → { created, updated }  (#55 · D13)
 *                                                저장된 시각을 읽지 않는다. 같거나 이른 시각이면 둘 다 false다
 *   removeRecent({ userId, courseId })        → { removed }  remove와 같은 규칙으로 RECENT만 지운다
 *   removeAllForUser({ userId })              → { removed: 지운 행 수 }  #59 탈퇴 정리. 다시 불러도 성공(0)
 *   created/removed는 조건부 쓰기의 실제 결과다. 같은 요청이 동시에 와도 하나만 true다.
 *   listSaved({ userId, limit?, cursor? })    → { items: [{ course_id, saved_at }], nextCursor? }
 *   listRecent({ userId, limit?, cursor? })   → { items: [{ course_id, viewed_at, updated_at }], nextCursor? }  최신순
 *
 * 코스 존재 확인과 코스 상세 합치기는 유스케이스 책임이라 이 계약에 넣지 않는다.
 * 커서는 불투명 값이다. 계약은 "커서로 이어 읽으면 누락·중복이 없다"만 확인한다.
 *
 * 하네스: makeHarness() → { store, settleIndexes?, cleanup? }
 *
 * 능력(DynamoDB 구현에서만 의미 있는 검사):
 *   'eventualIndex'  settleIndexes(): GSI 반영을 기다린다(DynamoDB Local은 즉시, mock은 지연 해제)
 */
const { DYNAMO_ONLY, testForDynamo, useHarness } = require('./support/contract');

const ERROR = { name: 'ValidationError' };

const USER = 'user-a';
const OTHER_USER = 'user-b';

const at = (minute) => new Date(Date.UTC(2026, 11, 1, 9, minute)).toISOString();

const readAll = async (list, userId, limit) => {
  const pages = [];
  let cursor;
  do {
    const page = await list({ userId, limit, cursor });
    pages.push(page);
    cursor = page.nextCursor;
  } while (cursor !== undefined && cursor !== null && pages.length < 100);
  return pages;
};

function describeUserCourseStoreContract(name, makeHarness, adapter) {
  describe(`UserCourseStore 계약: ${name}`, () => {
    const setup = useHarness(makeHarness);

    test('getCounts: 사용자별로 중복과 삭제를 반영해 두 목록의 전체 개수를 센다', async () => {
      const { store } = await setup();
      const counts = () => store.getCounts({ userId: USER });
      expect(await counts()).toEqual({ saved_courses_count: 0, recent_courses_count: 0 });
      for (const userId of [USER, OTHER_USER]) {
        for (const courseId of ['a', 'b', 'a']) {
          await store.save({ userId, courseId, savedAt: at(1) });
          await store.recordRecent({ userId, courseId, viewedAt: at(2) });
        }
      }
      expect(await counts()).toEqual({ saved_courses_count: 2, recent_courses_count: 2 });
      await store.remove({ userId: USER, courseId: 'a' });
      expect(await counts()).toEqual({ saved_courses_count: 1, recent_courses_count: 2 });
    });

    describe('save / remove', () => {
      test('재요청해도 같은 상태: 같은 코스를 두 번 저장해도 항목은 하나이고 최초 savedAt을 유지한다', async () => {
        const { store } = await setup();

        await expect(store.save({ userId: USER, courseId: 'c1', savedAt: at(0) })).resolves.toEqual(
          {
            created: true,
          },
        );
        await expect(store.save({ userId: USER, courseId: 'c1', savedAt: at(5) })).resolves.toEqual(
          {
            created: false,
          },
        );

        const { items } = await store.listSaved({ userId: USER });
        expect(items).toEqual([{ course_id: 'c1', saved_at: at(0) }]);
      });

      test('동시 저장: 같은 코스를 동시에 저장해도 created는 하나뿐이고 항목도 하나다', async () => {
        const { store } = await setup();

        const results = await Promise.all(
          [0, 1, 2].map((minute) =>
            store.save({ userId: USER, courseId: 'c1', savedAt: at(minute) }),
          ),
        );

        expect(results.filter((result) => result.created)).toHaveLength(1);
        const { items } = await store.listSaved({ userId: USER });
        expect(items).toHaveLength(1);
      });

      test('재요청해도 같은 상태: 같은 코스를 두 번 삭제하면 처음만 removed이고 삭제된 상태다', async () => {
        const { store } = await setup();
        await store.save({ userId: USER, courseId: 'c1', savedAt: at(0) });

        await expect(store.remove({ userId: USER, courseId: 'c1' })).resolves.toEqual({
          removed: true,
        });
        await expect(store.remove({ userId: USER, courseId: 'c1' })).resolves.toEqual({
          removed: false,
        });

        await expect(store.listSaved({ userId: USER })).resolves.toMatchObject({ items: [] });
      });

      test('재요청해도 같은 상태: 저장한 적 없는 코스를 삭제해도 오류 없이 removed:false다', async () => {
        const { store } = await setup();

        await expect(store.remove({ userId: USER, courseId: 'never' })).resolves.toEqual({
          removed: false,
        });
      });

      test('remove는 같은 코스의 최근 기록을 지우지 않는다', async () => {
        const { store } = await setup();
        await store.save({ userId: USER, courseId: 'c1', savedAt: at(0) });
        await store.recordRecent({ userId: USER, courseId: 'c1', viewedAt: at(1) });

        await store.remove({ userId: USER, courseId: 'c1' });

        await expect(store.listRecent({ userId: USER })).resolves.toMatchObject({
          items: [{ course_id: 'c1' }],
        });
      });

      test('사용자마다 따로 저장한다: 다른 사용자의 저장 목록에 영향을 주지 않는다', async () => {
        const { store } = await setup();

        await store.save({ userId: USER, courseId: 'c1', savedAt: at(0) });
        await store.save({ userId: OTHER_USER, courseId: 'c2', savedAt: at(1) });
        await store.remove({ userId: OTHER_USER, courseId: 'c1' });

        await expect(store.listSaved({ userId: USER })).resolves.toMatchObject({
          items: [{ course_id: 'c1', saved_at: at(0) }],
        });
        await expect(store.listSaved({ userId: OTHER_USER })).resolves.toMatchObject({
          items: [{ course_id: 'c2', saved_at: at(1) }],
        });
      });
    });

    describe('recordRecent', () => {
      test('사용자와 코스마다 RECENT 하나: 같은 코스를 여러 번 기록해도 항목은 하나이고 처음만 created다', async () => {
        const { store } = await setup();

        const results = [];
        for (const minute of [0, 1, 2, 2]) {
          results.push(
            await store.recordRecent({ userId: USER, courseId: 'c1', viewedAt: at(minute) }),
          );
        }

        expect(results).toEqual([
          { created: true, viewed_at: at(0), updated_at: at(0) },
          { created: false, viewed_at: at(0), updated_at: at(1) },
          { created: false, viewed_at: at(0), updated_at: at(2) },
          { created: false, viewed_at: at(0), updated_at: at(2) },
        ]);

        const { items } = await store.listRecent({ userId: USER });
        expect(items).toHaveLength(1);
      });

      test('사용자와 코스마다 RECENT 하나: 최초 viewedAt을 유지하고 updatedAt은 최신 기록 시각으로 바꾼다', async () => {
        const { store } = await setup();

        await store.recordRecent({ userId: USER, courseId: 'c1', viewedAt: at(0) });
        await store.recordRecent({ userId: USER, courseId: 'c1', viewedAt: at(7) });

        const { items } = await store.listRecent({ userId: USER });
        expect(items).toEqual([{ course_id: 'c1', viewed_at: at(0), updated_at: at(7) }]);
      });

      test('사용자와 코스마다 RECENT 하나: 더 이른 시각의 기록이 늦게 와도 updatedAt을 되돌리지 않는다', async () => {
        const { store } = await setup();

        await store.recordRecent({ userId: USER, courseId: 'c1', viewedAt: at(10) });
        // 조건 실패로 아무것도 바꾸지 않아도 저장된 실제 시각을 돌려준다.
        await expect(
          store.recordRecent({ userId: USER, courseId: 'c1', viewedAt: at(3) }),
        ).resolves.toEqual({ created: false, viewed_at: at(10), updated_at: at(10) });

        const { items } = await store.listRecent({ userId: USER });
        expect(items).toEqual([{ course_id: 'c1', viewed_at: at(10), updated_at: at(10) }]);
      });

      test('동시 기록: 같은 코스를 동시에 기록해도 created는 하나이고 최초 시각과 가장 늦은 시각이 남는다', async () => {
        const { store } = await setup();

        const results = await Promise.all(
          [4, 9, 2].map((minute) =>
            store.recordRecent({ userId: USER, courseId: 'c1', viewedAt: at(minute) }),
          ),
        );

        expect(results.filter((result) => result.created)).toHaveLength(1);
        const { items } = await store.listRecent({ userId: USER });
        expect(items).toHaveLength(1);
        expect(items[0].updated_at).toBe(at(9));
        // 각 결과는 그 시점의 실제 행이다: viewed_at은 모두 같고 updated_at은 자기 시각 이상이다.
        for (const [i, minute] of [4, 9, 2].entries()) {
          expect(results[i].viewed_at).toBe(items[0].viewed_at);
          expect(results[i].updated_at >= at(minute)).toBe(true);
        }
        expect(items[0].viewed_at <= items[0].updated_at).toBe(true);
      });

      test('사용자와 코스마다 RECENT 하나: 같은 코스라도 사용자가 다르면 따로 기록한다', async () => {
        const { store } = await setup();

        await store.recordRecent({ userId: USER, courseId: 'c1', viewedAt: at(0) });
        await store.recordRecent({ userId: OTHER_USER, courseId: 'c1', viewedAt: at(1) });

        await expect(store.listRecent({ userId: USER })).resolves.toMatchObject({
          items: [{ course_id: 'c1', viewed_at: at(0), updated_at: at(0) }],
        });
        await expect(store.listRecent({ userId: OTHER_USER })).resolves.toMatchObject({
          items: [{ course_id: 'c1', viewed_at: at(1), updated_at: at(1) }],
        });
      });
    });

    describe('recordRecent (returnRecord: false, #55 · D13)', () => {
      const quiet = (store, minute, userId = USER) =>
        store.recordRecent({ userId, courseId: 'c1', viewedAt: at(minute), returnRecord: false });

      test('최초 기록은 created·updated이고 viewedAt으로 행을 만든다', async () => {
        const { store } = await setup();

        await expect(quiet(store, 4)).resolves.toEqual({ created: true, updated: true });

        await expect(store.listRecent({ userId: USER })).resolves.toMatchObject({
          items: [{ course_id: 'c1', viewed_at: at(4), updated_at: at(4) }],
        });
      });

      test('더 늦은 시각은 updated이고 최초 viewedAt을 유지한 채 updatedAt만 바꾼다', async () => {
        const { store } = await setup();
        await quiet(store, 1);

        await expect(quiet(store, 6)).resolves.toEqual({ created: false, updated: true });

        const { items } = await store.listRecent({ userId: USER });
        expect(items).toEqual([{ course_id: 'c1', viewed_at: at(1), updated_at: at(6) }]);
      });

      test.each([
        ['같은', 5],
        ['더 이른', 2],
      ])('%s 시각은 아무것도 바꾸지 않고 created·updated 모두 false다', async (_, minute) => {
        const { store } = await setup();
        await quiet(store, 5);

        await expect(quiet(store, minute)).resolves.toEqual({ created: false, updated: false });

        const { items } = await store.listRecent({ userId: USER });
        expect(items).toEqual([{ course_id: 'c1', viewed_at: at(5), updated_at: at(5) }]);
      });

      test('기본 기록과 같은 행을 쓴다: 이어서 기본 기록을 부르면 저장된 시각을 돌려준다', async () => {
        const { store } = await setup();
        await quiet(store, 3);
        await quiet(store, 8);

        await expect(
          store.recordRecent({ userId: USER, courseId: 'c1', viewedAt: at(7) }),
        ).resolves.toEqual({ created: false, viewed_at: at(3), updated_at: at(8) });
        expect(await store.getCounts({ userId: USER })).toEqual({
          saved_courses_count: 0,
          recent_courses_count: 1,
        });
      });

      test('입력이 잘못되면 ValidationError이고 아무것도 쓰지 않는다', async () => {
        const { store } = await setup();

        await expect(
          store.recordRecent({
            userId: USER,
            courseId: 'c1',
            viewedAt: 'not-a-date',
            returnRecord: false,
          }),
        ).rejects.toMatchObject(ERROR);
        expect((await store.getCounts({ userId: USER })).recent_courses_count).toBe(0);
      });
    });

    describe('removeRecent', () => {
      test('재요청해도 같은 상태: 처음만 removed이고 저장 목록에는 영향을 주지 않는다', async () => {
        const { store } = await setup();
        await store.save({ userId: USER, courseId: 'c1', savedAt: at(0) });
        await store.recordRecent({ userId: USER, courseId: 'c1', viewedAt: at(1) });

        await expect(store.removeRecent({ userId: USER, courseId: 'c1' })).resolves.toEqual({
          removed: true,
        });
        await expect(store.removeRecent({ userId: USER, courseId: 'c1' })).resolves.toEqual({
          removed: false,
        });

        await expect(store.listRecent({ userId: USER })).resolves.toMatchObject({ items: [] });
        await expect(store.listSaved({ userId: USER })).resolves.toMatchObject({
          items: [{ course_id: 'c1' }],
        });
        expect(await store.getCounts({ userId: USER })).toEqual({
          saved_courses_count: 1,
          recent_courses_count: 0,
        });
      });

      test('다른 사용자의 최근 기록은 지우지 않는다', async () => {
        const { store } = await setup();
        await store.recordRecent({ userId: OTHER_USER, courseId: 'c1', viewedAt: at(1) });

        await expect(store.removeRecent({ userId: USER, courseId: 'c1' })).resolves.toEqual({
          removed: false,
        });
        await expect(store.listRecent({ userId: OTHER_USER })).resolves.toMatchObject({
          items: [{ course_id: 'c1' }],
        });
      });

      test('지운 뒤 다시 기록하면 새 기록으로 만든다', async () => {
        const { store } = await setup();
        await store.recordRecent({ userId: USER, courseId: 'c1', viewedAt: at(5) });
        await store.removeRecent({ userId: USER, courseId: 'c1' });

        await expect(
          store.recordRecent({ userId: USER, courseId: 'c1', viewedAt: at(2) }),
        ).resolves.toEqual({ created: true, viewed_at: at(2), updated_at: at(2) });
        await expect(store.listRecent({ userId: USER })).resolves.toMatchObject({
          items: [{ course_id: 'c1', viewed_at: at(2), updated_at: at(2) }],
        });
      });
    });

    describe('removeAllForUser (#59 · D12 탈퇴 1단계)', () => {
      // 25개 단위 배치 삭제를 여러 번 거치도록 행을 25개보다 많이 만든다.
      const COURSES = Array.from({ length: 14 }, (_, i) => `c${String(i).padStart(2, '0')}`);
      const fill = async (store, userId) => {
        for (const courseId of COURSES) {
          await store.save({ userId, courseId, savedAt: at(1) });
          await store.recordRecent({ userId, courseId, viewedAt: at(2) });
        }
      };

      test('그 사용자의 저장·최근 기록을 모두 지우고 다른 사용자는 그대로 둔다', async () => {
        const { store, settleIndexes } = await setup();
        await fill(store, USER);
        await fill(store, OTHER_USER);

        await expect(store.removeAllForUser({ userId: USER })).resolves.toEqual({
          removed: COURSES.length * 2,
        });
        await settleIndexes?.();

        expect(await store.getCounts({ userId: USER })).toEqual({
          saved_courses_count: 0,
          recent_courses_count: 0,
        });
        expect((await store.listSaved({ userId: USER })).items).toEqual([]);
        expect((await store.listRecent({ userId: USER })).items).toEqual([]);
        expect(await store.getCounts({ userId: OTHER_USER })).toEqual({
          saved_courses_count: COURSES.length,
          recent_courses_count: COURSES.length,
        });
      });

      test('다시 불러도 성공한다: 지울 것이 없으면 removed 0', async () => {
        const { store } = await setup();
        await fill(store, USER);
        await store.removeAllForUser({ userId: USER });
        await expect(store.removeAllForUser({ userId: USER })).resolves.toEqual({ removed: 0 });
        await expect(store.removeAllForUser({ userId: 'never-used' })).resolves.toEqual({
          removed: 0,
        });
      });

      test('지운 뒤 다시 저장하면 새 기록으로 만든다', async () => {
        const { store } = await setup();
        await fill(store, USER);
        await store.removeAllForUser({ userId: USER });
        await expect(
          store.save({ userId: USER, courseId: 'c00', savedAt: at(5) }),
        ).resolves.toEqual({ created: true });
      });

      test.each([undefined, '', 42])('userId %p는 ValidationError', async (userId) => {
        const { store } = await setup();
        await expect(store.removeAllForUser({ userId })).rejects.toMatchObject(ERROR);
      });
    });

    describe('입력 검사', () => {
      test.each([
        ['save', { userId: USER, courseId: 'c1', savedAt: '' }],
        ['save', { userId: USER, courseId: 'c1', savedAt: 1764579600000 }],
        ['save', { userId: USER, courseId: '', savedAt: at(0) }],
        ['recordRecent', { userId: USER, courseId: 'c1', viewedAt: 'not-a-date' }],
        ['recordRecent', { userId: undefined, courseId: 'c1', viewedAt: at(0) }],
        ['remove', { userId: USER }],
        ['removeRecent', { userId: '', courseId: 'c1' }],
        ['listSaved', { userId: USER, limit: 0 }],
        ['listRecent', { userId: USER, limit: 1.5 }],
        ['listRecent', { userId: USER, cursor: 'not-a-cursor' }],
      ])('%s(%j)는 ValidationError로 거부하고 아무것도 쓰지 않는다', async (method, input) => {
        const { store } = await setup();

        await expect(store[method](input)).rejects.toMatchObject(ERROR);
        expect(await store.getCounts({ userId: USER })).toEqual({
          saved_courses_count: 0,
          recent_courses_count: 0,
        });
      });
    });

    test('시각은 UTC ISO 문자열로 정규화해 저장하므로 시간대가 달라도 순서 비교가 맞다', async () => {
      const { store } = await setup();

      await store.recordRecent({ userId: USER, courseId: 'c1', viewedAt: at(5) });
      // 09:03Z와 같은 시각이므로 09:05Z보다 이르다. 문자열 그대로 비교하면 늦은 시각으로 오인한다.
      await expect(
        store.recordRecent({ userId: USER, courseId: 'c1', viewedAt: '2026-12-01T18:03:00+09:00' }),
      ).resolves.toEqual({ created: false, viewed_at: at(5), updated_at: at(5) });
      await store.save({ userId: USER, courseId: 'c1', savedAt: '2026-12-01T18:03:00+09:00' });

      await expect(store.listRecent({ userId: USER })).resolves.toMatchObject({
        items: [{ course_id: 'c1', viewed_at: at(5), updated_at: at(5) }],
      });
      await expect(store.listSaved({ userId: USER })).resolves.toMatchObject({
        items: [{ course_id: 'c1', saved_at: at(3) }],
      });
    });

    describe('listRecent / listSaved', () => {
      test('최신순: 최근 목록은 updatedAt이 늦은 항목부터 돌려준다', async () => {
        const { store } = await setup();

        await store.recordRecent({ userId: USER, courseId: 'c1', viewedAt: at(1) });
        await store.recordRecent({ userId: USER, courseId: 'c2', viewedAt: at(2) });
        await store.recordRecent({ userId: USER, courseId: 'c3', viewedAt: at(3) });
        await store.recordRecent({ userId: USER, courseId: 'c1', viewedAt: at(4) });

        const { items } = await store.listRecent({ userId: USER });
        expect(items.map((item) => item.course_id)).toEqual(['c1', 'c3', 'c2']);
      });

      test('최신순: limit과 커서로 나눠 읽어도 순서가 이어지고 누락·중복이 없으며, 마지막 페이지에는 nextCursor가 없다', async () => {
        const { store } = await setup();
        for (let i = 1; i <= 5; i += 1) {
          await store.recordRecent({ userId: USER, courseId: `c${i}`, viewedAt: at(i) });
        }

        const pages = await readAll(store.listRecent.bind(store), USER, 2);

        expect(pages.map((page) => page.items.length)).toEqual([2, 2, 1]);
        expect(pages.flatMap((page) => page.items.map((item) => item.course_id))).toEqual([
          'c5',
          'c4',
          'c3',
          'c2',
          'c1',
        ]);
        expect(pages[pages.length - 1].nextCursor ?? null).toBeNull();
      });

      test('저장 목록도 limit과 커서로 나눠 읽으면 누락·중복이 없다', async () => {
        const { store } = await setup();
        for (let i = 1; i <= 5; i += 1) {
          await store.save({ userId: USER, courseId: `c${i}`, savedAt: at(i) });
        }

        const pages = await readAll(store.listSaved.bind(store), USER, 2);

        const ids = pages.flatMap((page) => page.items.map((item) => item.course_id));
        expect(ids).toEqual(['c5', 'c4', 'c3', 'c2', 'c1']);
        expect(pages[pages.length - 1].nextCursor ?? null).toBeNull();
      });

      test('페이지 크기와 개수가 딱 맞으면 마지막 페이지에 nextCursor가 없다', async () => {
        const { store } = await setup();
        for (let i = 1; i <= 4; i += 1) {
          await store.save({ userId: USER, courseId: `c${i}`, savedAt: at(i) });
        }

        const pages = await readAll(store.listSaved.bind(store), USER, 2);

        expect(pages.map((page) => page.items.length)).toEqual([2, 2]);
        expect(pages[1].nextCursor ?? null).toBeNull();
      });

      test('커서로 이어 읽는 사이에 새 기록이 들어와도 이미 읽은 항목을 다시 주지 않는다', async () => {
        const { store } = await setup();
        for (let i = 1; i <= 4; i += 1) {
          await store.save({ userId: USER, courseId: `c${i}`, savedAt: at(i) });
        }

        const first = await store.listSaved({ userId: USER, limit: 2 });
        await store.save({ userId: USER, courseId: 'new', savedAt: at(30) });
        const second = await store.listSaved({ userId: USER, limit: 2, cursor: first.nextCursor });

        expect(first.items.map((item) => item.course_id)).toEqual(['c4', 'c3']);
        expect(second.items.map((item) => item.course_id)).toEqual(['c2', 'c1']);
      });

      test('목록 항목은 코스 ID와 기록 시각만 담는다(코스 상세 합치기는 유스케이스 책임)', async () => {
        const { store } = await setup();

        await store.save({ userId: USER, courseId: 'c1', savedAt: at(0) });
        await store.recordRecent({ userId: USER, courseId: 'c1', viewedAt: at(1) });

        const saved = await store.listSaved({ userId: USER });
        const recent = await store.listRecent({ userId: USER });
        expect(Object.keys(saved.items[0]).sort()).toEqual(['course_id', 'saved_at']);
        expect(Object.keys(recent.items[0]).sort()).toEqual([
          'course_id',
          'updated_at',
          'viewed_at',
        ]);
      });

      test('저장과 최근 기록은 서로 섞이지 않는다', async () => {
        const { store } = await setup();

        await store.save({ userId: USER, courseId: 'saved-only', savedAt: at(0) });
        await store.recordRecent({ userId: USER, courseId: 'recent-only', viewedAt: at(1) });

        const saved = await store.listSaved({ userId: USER });
        const recent = await store.listRecent({ userId: USER });
        expect(saved.items.map((item) => item.course_id)).toEqual(['saved-only']);
        expect(recent.items.map((item) => item.course_id)).toEqual(['recent-only']);
      });

      test('기록이 없는 사용자는 빈 목록을 돌려주고 nextCursor가 없다', async () => {
        const { store } = await setup();

        const saved = await store.listSaved({ userId: 'nobody' });
        const recent = await store.listRecent({ userId: 'nobody' });
        expect(saved.items).toEqual([]);
        expect(recent.items).toEqual([]);
        expect(saved.nextCursor ?? null).toBeNull();
        expect(recent.nextCursor ?? null).toBeNull();
      });

      testForDynamo(adapter)(
        `${DYNAMO_ONLY} GSI 최종 일관성: 인덱스 반영을 기다린 뒤에는 최근 목록이 최신순이다`,
        async () => {
          const { store, settleIndexes } = await setup();

          await store.recordRecent({ userId: USER, courseId: 'c1', viewedAt: at(1) });
          await store.recordRecent({ userId: USER, courseId: 'c2', viewedAt: at(2) });
          await store.recordRecent({ userId: USER, courseId: 'c1', viewedAt: at(3) });
          await settleIndexes();

          const { items } = await store.listRecent({ userId: USER });
          expect(items).toEqual([
            { course_id: 'c1', viewed_at: at(1), updated_at: at(3) },
            { course_id: 'c2', viewed_at: at(2), updated_at: at(2) },
          ]);
        },
      );
    });
  });
}

module.exports = { describeUserCourseStoreContract };
