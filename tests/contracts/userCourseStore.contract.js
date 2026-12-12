/**
 * UserCourseStore 포트 계약 (PORT_CONTRACTS.md 1절).
 *
 * 포트 (#115):
 *   getCounts({ userId }) → { saved_courses_count, recent_courses_count }
 *   save({ userId, courseId, savedAt })       → void   재요청해도 같은 상태(최초 savedAt 유지)
 *   remove({ userId, courseId })              → void   재요청해도 같은 상태(없는 항목도 오류 없음)
 *   recordRecent({ userId, courseId, viewedAt }) → void 사용자·코스별 RECENT 하나. 최초 viewedAt 유지, 최신 updatedAt만 반영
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

        await store.save({ userId: USER, courseId: 'c1', savedAt: at(0) });
        await store.save({ userId: USER, courseId: 'c1', savedAt: at(5) });

        const { items } = await store.listSaved({ userId: USER });
        expect(items).toEqual([{ course_id: 'c1', saved_at: at(0) }]);
      });

      test('재요청해도 같은 상태: 같은 코스를 두 번 삭제해도 오류 없이 삭제된 상태다', async () => {
        const { store } = await setup();
        await store.save({ userId: USER, courseId: 'c1', savedAt: at(0) });

        await expect(store.remove({ userId: USER, courseId: 'c1' })).resolves.toBeUndefined();
        await expect(store.remove({ userId: USER, courseId: 'c1' })).resolves.toBeUndefined();

        await expect(store.listSaved({ userId: USER })).resolves.toMatchObject({ items: [] });
      });

      test('재요청해도 같은 상태: 저장한 적 없는 코스를 삭제해도 오류 없이 완료한다', async () => {
        const { store } = await setup();

        await expect(store.remove({ userId: USER, courseId: 'never' })).resolves.toBeUndefined();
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
      test('사용자와 코스마다 RECENT 하나: 같은 코스를 여러 번 기록해도 항목은 하나다', async () => {
        const { store } = await setup();

        await store.recordRecent({ userId: USER, courseId: 'c1', viewedAt: at(0) });
        await store.recordRecent({ userId: USER, courseId: 'c1', viewedAt: at(1) });
        await store.recordRecent({ userId: USER, courseId: 'c1', viewedAt: at(2) });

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
        await store.recordRecent({ userId: USER, courseId: 'c1', viewedAt: at(3) });

        const { items } = await store.listRecent({ userId: USER });
        expect(items).toEqual([{ course_id: 'c1', viewed_at: at(10), updated_at: at(10) }]);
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
        expect([...ids].sort()).toEqual(['c1', 'c2', 'c3', 'c4', 'c5']);
        expect(pages[pages.length - 1].nextCursor ?? null).toBeNull();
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
