/**
 * UserProfileStore 포트 계약 (PORT_CONTRACTS.md 1절).
 *
 * 포트:
 *   get(userId)                   → Profile | null
 *   create(profile)               → Profile   조건부·멱등. 이미 있으면 덮어쓰지 않고 저장된 프로필을 돌려준다
 *   update({ userId, changes })   → Profile   허용 필드(PROFILE_MUTABLE_FIELDS)만 바꾼다. 다른 필드가 있으면 ValidationError
 *   deactivate({ userId, at })    → Profile   isActive=false, deactivatedAt=at
 *
 * Profile은 Cognito 신원과 별개인 프로필이다(업무 이름: userId, email, nickname, language,
 * distanceUnit, isDarkModeEnabled, allowLocationStorage, isActive, createdAt).
 * Cognito 호출은 이 Store의 책임이 아니다.
 *
 * 하네스: makeHarness() → { store, cleanup? }
 */
const { useHarness } = require('./support/contract');
const {
  PROFILE_MUTABLE_FIELDS,
} = require('../../layers/data-access/nodejs/ports/UserProfileStore');

const profile = (overrides = {}) => ({
  userId: 'user-a',
  email: 'user-a@example.com',
  nickname: '걷는사람',
  language: 'ko',
  distanceUnit: 'km',
  isDarkModeEnabled: false,
  allowLocationStorage: true,
  isActive: true,
  createdAt: '2026-12-01T09:00:00.000Z',
  ...overrides,
});

function describeUserProfileStoreContract(name, makeHarness) {
  describe(`UserProfileStore 계약: ${name}`, () => {
    const setup = useHarness(makeHarness);

    test('get: 없는 사용자는 null을 반환한다', async () => {
      const { store } = await setup();

      await expect(store.get('nobody')).resolves.toBeNull();
    });

    test('create: 저장한 프로필을 돌려주고 get으로 같은 프로필을 읽는다', async () => {
      const { store } = await setup();

      const created = await store.create(profile());

      expect(created).toMatchObject(profile());
      await expect(store.get('user-a')).resolves.toEqual(created);
    });

    test('조건부 멱등 생성: 같은 프로필을 다시 생성해도 오류 없이 같은 프로필을 돌려준다', async () => {
      const { store } = await setup();

      const first = await store.create(profile());
      const second = await store.create(profile());

      expect(second).toEqual(first);
    });

    test('조건부 멱등 생성: 이미 있는 사용자를 다른 내용으로 생성해도 덮어쓰지 않는다', async () => {
      const { store } = await setup();
      const first = await store.create(profile());

      const second = await store.create(profile({ nickname: '덮어쓰기', language: 'en' }));

      expect(second).toEqual(first);
      await expect(store.get('user-a')).resolves.toEqual(first);
    });

    test('허용 필드만 변경: 허용 필드는 바꾸고 나머지 필드는 그대로 둔다', async () => {
      const { store } = await setup();
      await store.create(profile());
      const changes = {
        nickname: '새이름',
        language: 'en',
        distanceUnit: 'mi',
        isDarkModeEnabled: true,
        allowLocationStorage: false,
      };
      expect(Object.keys(changes).sort()).toEqual([...PROFILE_MUTABLE_FIELDS].sort());

      const updated = await store.update({ userId: 'user-a', changes });

      expect(updated).toEqual({ ...profile(), ...changes });
      await expect(store.get('user-a')).resolves.toEqual(updated);
    });

    test('허용 필드만 변경: 일부 필드만 주면 그 필드만 바꾼다', async () => {
      const { store } = await setup();
      await store.create(profile());

      const updated = await store.update({ userId: 'user-a', changes: { nickname: '새이름' } });

      expect(updated).toEqual(profile({ nickname: '새이름' }));
    });

    test.each([
      ['userId', 'user-b'],
      ['email', 'other@example.com'],
      ['isActive', false],
      ['createdAt', '2020-01-01T00:00:00.000Z'],
      ['passwordHash', 'not-allowed'],
    ])(
      '허용 필드만 변경: 허용되지 않은 필드 %s가 있으면 ValidationError로 거부하고 아무것도 바꾸지 않는다',
      async (field, value) => {
        const { store } = await setup();
        await store.create(profile());

        await expect(
          store.update({ userId: 'user-a', changes: { nickname: '새이름', [field]: value } }),
        ).rejects.toMatchObject({ name: 'ValidationError' });

        await expect(store.get('user-a')).resolves.toEqual(profile());
      },
    );

    test('update: 없는 사용자는 NotFoundError로 거부하고 새로 만들지 않는다', async () => {
      const { store } = await setup();

      await expect(
        store.update({ userId: 'nobody', changes: { nickname: '새이름' } }),
      ).rejects.toMatchObject({ name: 'NotFoundError' });

      await expect(store.get('nobody')).resolves.toBeNull();
    });

    test('deactivate: isActive를 false로 바꾸고 비활성 시각을 남기며 다른 필드는 그대로 둔다', async () => {
      const { store } = await setup();
      await store.create(profile());
      const at = '2026-12-05T00:00:00.000Z';

      const deactivated = await store.deactivate({ userId: 'user-a', at });

      expect(deactivated).toEqual({ ...profile(), isActive: false, deactivatedAt: at });
      await expect(store.get('user-a')).resolves.toEqual(deactivated);
    });

    test('deactivate: 없는 사용자는 NotFoundError로 거부한다', async () => {
      const { store } = await setup();

      await expect(
        store.deactivate({ userId: 'nobody', at: '2026-12-05T00:00:00.000Z' }),
      ).rejects.toMatchObject({ name: 'NotFoundError' });
    });
  });
}

module.exports = { describeUserProfileStoreContract };
