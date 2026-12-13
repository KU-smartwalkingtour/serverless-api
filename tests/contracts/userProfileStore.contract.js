/**
 * UserProfileStore 포트 계약 (PORT_CONTRACTS.md 1절).
 *
 * 포트:
 *   get(userId)                   → Profile | null
 *   findByEmail(email)            → { id, email, nickname } | null   기존 EmailIndex 조회 (#47)
 *   create(profile)               → Profile   조건부·멱등. 이미 있으면 덮어쓰지 않고 저장된 프로필을 돌려준다
 *                                   포트 입력({ userId })과 AS-IS register DB 행({ user_id, sort_key }) 둘 다 받는다
 *   update({ userId, changes }) → 설정 5개. 허용 필드 외 변경은 ValidationError
 *   deactivate({ userId, at }) → 프로필과 is_active=false, deleted_at=at
 *                                 #59: 이미 탈퇴했으면 쓰지 않고 처음 deleted_at을 돌려준다(재호출 멱등)
 *   isWithdrawn(userId)        → boolean  #59: 탈퇴 상태인지. 없는 사용자는 false
 * #115 조회는 공개 프로필 6개 필드만 반환한다.
 *
 * 하네스: makeHarness() → { store, cleanup? }
 */
const { useHarness } = require('./support/contract');
const { PROFILE_MUTABLE_FIELDS } = require('data-access/ports/UserProfileStore');

const profile = (overrides = {}) => ({
  userId: 'user-a',
  email: 'user-a@example.com',
  nickname: '걷는사람',
  language: 'ko',
  distance_unit: 'km',
  is_dark_mode_enabled: false,
  allow_location_storage: true,
  is_active: true,
  created_at: '2026-12-01T09:00:00.000Z',
  ...overrides,
});

const settings = (overrides = {}) => ({
  nickname: '걷는사람',
  language: 'ko',
  distance_unit: 'km',
  is_dark_mode_enabled: false,
  allow_location_storage: true,
  ...overrides,
});
const published = (overrides = {}) => ({ email: 'user-a@example.com', ...settings(overrides) });

/** AS-IS register(src/services/authService.js)가 USER_TABLE에 쓰던 행. */
const registerRow = (overrides = {}) => ({
  user_id: 'cognito-sub-a',
  sort_key: 'USER_INFO_ITEM',
  email: 'new@example.com',
  nickname: null,
  is_active: true,
  created_at: '2026-12-01T09:00:00.000Z',
  updated_at: '2026-12-01T09:00:00.000Z',
  deleted_at: null,
  language: 'ko',
  distance_unit: 'km',
  is_dark_mode_enabled: false,
  allow_location_storage: false,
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

      expect(created).toStrictEqual(published());
      await expect(store.get('user-a')).resolves.toEqual(created);
    });

    test('create: AS-IS register의 DB 행(user_id, sort_key)을 그대로 받아 저장한다', async () => {
      const { store } = await setup();
      const expected = {
        email: 'new@example.com',
        nickname: null,
        language: 'ko',
        distance_unit: 'km',
        is_dark_mode_enabled: false,
        allow_location_storage: false,
      };

      await expect(store.create(registerRow())).resolves.toStrictEqual(expected);
      await expect(store.get('cognito-sub-a')).resolves.toStrictEqual(expected);
      await expect(store.findByEmail('new@example.com')).resolves.toStrictEqual({
        id: 'cognito-sub-a',
        email: 'new@example.com',
        nickname: null,
      });
    });

    test('create: register 행으로 재가입을 요청해도 이미 바꾼 설정을 초기화하지 않는다', async () => {
      const { store } = await setup();
      await store.create(registerRow());
      const changes = { nickname: '산책러', language: 'en', is_dark_mode_enabled: true };
      await store.update({ userId: 'cognito-sub-a', changes });

      const again = await store.create(registerRow({ created_at: '2026-12-09T00:00:00.000Z' }));

      const expected = {
        email: 'new@example.com',
        nickname: '산책러',
        language: 'en',
        distance_unit: 'km',
        is_dark_mode_enabled: true,
        allow_location_storage: false,
      };
      expect(again).toStrictEqual(expected);
      await expect(store.get('cognito-sub-a')).resolves.toStrictEqual(expected);
    });

    test.each([
      ['사용자 ID 없음', { email: 'a@example.com' }],
      ['빈 사용자 ID', { userId: '', email: 'a@example.com' }],
      ['userId와 user_id 불일치', { userId: 'user-a', user_id: 'user-b' }],
      ['프로필이 아닌 sort_key', { user_id: 'user-a', sort_key: 'TOKEN#1' }],
    ])('create: %s이면 ValidationError로 거부하고 저장하지 않는다', async (_, input) => {
      const { store } = await setup();

      await expect(store.create(input)).rejects.toMatchObject({ name: 'ValidationError' });

      await expect(store.get('user-a')).resolves.toBeNull();
      await expect(store.get('user-b')).resolves.toBeNull();
    });

    test('findByEmail: 없는 이메일은 null을 반환한다', async () => {
      const { store } = await setup();
      await store.create(profile());

      await expect(store.findByEmail('nobody@example.com')).resolves.toBeNull();
    });

    test('findByEmail: 이메일로 찾은 사용자의 id, email, nickname만 반환한다', async () => {
      const { store } = await setup();
      await store.create(profile());
      await store.create(profile({ userId: 'user-b', email: 'user-b@example.com', nickname: 'B' }));

      await expect(store.findByEmail('user-b@example.com')).resolves.toStrictEqual({
        id: 'user-b',
        email: 'user-b@example.com',
        nickname: 'B',
      });
      await expect(store.findByEmail('user-a@example.com')).resolves.toStrictEqual({
        id: 'user-a',
        email: 'user-a@example.com',
        nickname: '걷는사람',
      });
    });

    test('findByEmail: AS-IS login처럼 비활성 사용자도 찾는다', async () => {
      const { store } = await setup();
      await store.create(profile());
      await store.deactivate({ userId: 'user-a', at: '2026-12-05T00:00:00.000Z' });

      await expect(store.findByEmail('user-a@example.com')).resolves.toMatchObject({
        id: 'user-a',
      });
    });

    test('조회는 저장 전용 필드를 빼고 기존 기본값을 적용한다', async () => {
      const { store } = await setup();
      const input = profile({
        language: '',
        distance_unit: null,
        allow_location_storage: null,
        is_dark_mode_enabled: null,
        sort_key: 'USER_INFO_ITEM',
      });
      expect(await store.create(input)).toStrictEqual(published({ allow_location_storage: false }));
    });

    test('생성과 변경에 같은 snake_case 설정 이름을 사용한다', async () => {
      const { store } = await setup();
      const initial = { distance_unit: 'mi', is_dark_mode_enabled: true };
      await store.create(profile(initial));
      expect(await store.get('user-a')).toEqual(published(initial));
      expect(
        await store.update({
          userId: 'user-a',
          changes: { distance_unit: 'km', is_dark_mode_enabled: false },
        }),
      ).toStrictEqual(settings());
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
        distance_unit: 'mi',
        is_dark_mode_enabled: true,
        allow_location_storage: false,
      };
      expect(Object.keys(changes).sort()).toEqual([...PROFILE_MUTABLE_FIELDS].sort());

      const updated = await store.update({ userId: 'user-a', changes });

      expect(updated).toStrictEqual(changes);
      await expect(store.get('user-a')).resolves.toEqual(published(changes));
    });

    test('허용 필드만 변경: 일부 필드만 주면 그 필드만 바꾼다', async () => {
      const { store } = await setup();
      await store.create(profile());

      const updated = await store.update({ userId: 'user-a', changes: { nickname: '새이름' } });

      expect(updated).toEqual(settings({ nickname: '새이름' }));
    });

    test('허용 필드만 변경: undefined로 준 필드는 바꾸지 않는다', async () => {
      const { store } = await setup();
      await store.create(profile());

      const updated = await store.update({
        userId: 'user-a',
        changes: { nickname: undefined, language: 'en' },
      });

      expect(updated).toStrictEqual(settings({ language: 'en' }));
      await expect(store.get('user-a')).resolves.toStrictEqual(published({ language: 'en' }));
    });

    test.each([
      ['userId', 'user-b'],
      ['email', 'other@example.com'],
      ['distanceUnit', 'mi'],
      ['isDarkModeEnabled', true],
      ['allowLocationStorage', false],
      ['is_active', false],
      ['deleted_at', '2026-12-01T09:00:00Z'],
      ['created_at', '2020-01-01T00:00:00.000Z'],
      ['password_hash', 'not-allowed'],
    ])(
      '허용 필드만 변경: 허용되지 않은 필드 %s가 있으면 ValidationError로 거부하고 아무것도 바꾸지 않는다',
      async (field, value) => {
        const { store } = await setup();
        await store.create(profile());

        await expect(
          store.update({ userId: 'user-a', changes: { nickname: '새이름', [field]: value } }),
        ).rejects.toMatchObject({ name: 'ValidationError' });

        await expect(store.get('user-a')).resolves.toEqual(published());
      },
    );

    test('update: 없는 사용자는 NotFoundError로 거부하고 새로 만들지 않는다', async () => {
      const { store } = await setup();

      await expect(
        store.update({ userId: 'nobody', changes: { nickname: '새이름' } }),
      ).rejects.toMatchObject({ name: 'NotFoundError' });

      await expect(store.get('nobody')).resolves.toBeNull();
    });

    test('deactivate: is_active를 false로 바꾸고 비활성 시각을 남기며 다른 필드는 그대로 둔다', async () => {
      const { store } = await setup();
      await store.create(profile());
      const at = '2026-12-05T00:00:00.000Z';

      const deactivated = await store.deactivate({ userId: 'user-a', at });

      expect(deactivated).toEqual({ ...published(), is_active: false, deleted_at: at });
      await expect(store.get('user-a')).resolves.toStrictEqual(published());
    });

    test('deactivate: 없는 사용자는 NotFoundError로 거부한다', async () => {
      const { store } = await setup();

      await expect(
        store.deactivate({ userId: 'nobody', at: '2026-12-05T00:00:00.000Z' }),
      ).rejects.toMatchObject({ name: 'NotFoundError' });
    });

    test('deactivate 재호출(#59): 처음 탈퇴 시각을 유지하고 같은 결과를 돌려준다', async () => {
      const { store } = await setup();
      await store.create(profile());
      const first = '2026-12-05T00:00:00.000Z';

      const once = await store.deactivate({ userId: 'user-a', at: first });
      const again = await store.deactivate({ userId: 'user-a', at: '2026-12-06T00:00:00.000Z' });

      expect(again).toEqual(once);
      expect(again.deleted_at).toBe(first);
    });

    test('isWithdrawn(#59): 활성·없는 사용자는 false, 탈퇴 뒤에는 true', async () => {
      const { store } = await setup();
      await store.create(profile());
      await expect(store.isWithdrawn('user-a')).resolves.toBe(false);
      await expect(store.isWithdrawn('nobody')).resolves.toBe(false);

      await store.deactivate({ userId: 'user-a', at: '2026-12-05T00:00:00.000Z' });

      await expect(store.isWithdrawn('user-a')).resolves.toBe(true);
    });
  });
}

module.exports = { describeUserProfileStoreContract };
