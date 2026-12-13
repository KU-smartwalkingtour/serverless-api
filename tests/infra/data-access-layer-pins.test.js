/**
 * #43(D9) · data-access Layer 함수별 버전 고정.
 * 배포 없이 sst.config.ts를 읽어 함수별 Layer 설정을 확인한다.
 * Pulumi의 ignoreChanges 동작(생성 때는 입력값, 갱신 때는 배포 상태값 유지)은 deploy()로 흉내 낸다.
 * 실제 Pulumi 엔진과 AWS 동작은 이 테스트로 확인하지 못한다. 버전 번호와 상태값은 설명용 예시다.
 */
const fs = require('node:fs');
const path = require('node:path');
const { loadSstConfig } = require('../helpers/load-sst-config');

const ROOT = path.resolve(__dirname, '../..');
const PINS_FILE = path.join(ROOT, 'layers/data-access/pins.json');
const LAYER_DIR = path.join(ROOT, 'layers/data-access/nodejs');
const PUBLISHED = 'layer:DataAccessLayer';
const pinned = (version) => `layer-unversioned:DataAccessLayer:${version}`;

/**
 * #53(D3): Layer를 쓰는 함수는 도메인 Lambda 4개와 #58 가입 확인 트리거다. 기존 5개 함수는 지웠다.
 * #58: 트리거는 새로 만드는 함수라 기본값 keep으로도 첫 배포 때 그 배포의 발행본(UserProfileStore.create 포함)을 연결한다.
 */
const CONSUMERS = [
  'CourseCatalogFunction',
  'UserActivityFunction',
  'IdentityFunction',
  'SafetyInfoFunction',
  'IdentityPostConfirmationFunction',
];
const LEGACY_FUNCTIONS = [
  'AuthFunction',
  'CoursesFunction',
  'UserFunction',
  'WeatherFunction',
  'MedicalFunction',
];

const load = (stages, stage = 'dev') =>
  loadSstConfig({ stage, files: { [PINS_FILE]: JSON.stringify({ stages }) } });

/** SST가 넘기는 Pulumi 리소스 옵션에 transform.function을 적용한 결과 */
const optionsOf = (fn, initial = {}) => {
  const opts = { ...initial };
  fn.transform?.function?.({}, opts, 'fn');
  return opts;
};
const keepsLayers = (fn) => (optionsOf(fn).ignoreChanges ?? []).includes('layers');

/**
 * 배포 결과의 Layer 참조. state에 있는 함수는 이미 배포된 함수다(값이 undefined면 Layer 없음).
 * ignoreChanges가 있으면 갱신 때 상태값을 유지하고, 새로 만드는 함수는 입력값을 쓴다.
 */
const deploy = ({ functions }, state = {}) =>
  Object.fromEntries(
    Object.entries(functions).map(([name, fn]) => [
      name,
      name in state && keepsLayers(fn) ? state[name] : fn.layers,
    ]),
  );

/** Layer 참조와 transform을 뺀 함수 설정과 Route. 고정을 바꿔도 이 값은 같아야 한다. */
const withoutLayers = ({ functions, routes, layers, layerOptions }) => ({
  functions: Object.fromEntries(
    Object.entries(functions).map(([name, { layers: _l, transform: _t, ...rest }]) => [name, rest]),
  ),
  routes,
  layers,
  layerOptions,
});

/** 지금 배포된 환경을 흉내 낸 상태: 도메인 함수 4개가 모두 이전 발행본 하나를 쓴다 */
const OLD = 'deployed-layer-version-before-this-change';
const currentState = () => Object.fromEntries(CONSUMERS.map((name) => [name, [OLD]]));

describe('keep 기본값: 이미 연결된 함수는 이전 버전을 유지한다', () => {
  test('값이 없거나 "keep"인 함수에는 Layer 변경을 무시하는 Pulumi 옵션을 건다', async () => {
    const absent = await load({ dev: {} });
    const explicit = await load({ dev: Object.fromEntries(CONSUMERS.map((n) => [n, 'keep'])) });
    for (const config of [absent, explicit]) {
      for (const name of CONSUMERS) {
        expect(optionsOf(config.functions[name])).toEqual({ ignoreChanges: ['layers'] });
      }
    }
  });

  test('기존 ignoreChanges 항목은 지우지 않고 layers만 더한다', async () => {
    const { functions } = await load({ dev: {} });
    expect(optionsOf(functions.SafetyInfoFunction, { ignoreChanges: ['description'] })).toEqual({
      ignoreChanges: ['description', 'layers'],
    });
  });

  test('"published"와 정수 고정 함수에는 ignoreChanges를 걸지 않는다', async () => {
    const { functions } = await load({
      dev: { CourseCatalogFunction: 'published', UserActivityFunction: 7 },
    });
    expect(functions.CourseCatalogFunction.transform).toBeUndefined();
    expect(functions.UserActivityFunction.transform).toBeUndefined();
  });

  test('keep만 있는 환경에 재배포해도 기존 함수는 상태값을 유지하고 최신 발행본을 따라가지 않는다', async () => {
    const result = deploy(await load({ dev: {} }), currentState());
    expect(result).toEqual(currentState());
  });

  test('keep인 함수를 처음 만들 때(새 stage)는 이번 배포의 발행본을 연결한다', async () => {
    const result = deploy(await load({}, 'personal-stage'), {});
    expect(result).toEqual(Object.fromEntries(CONSUMERS.map((n) => [n, [PUBLISHED]])));
  });

  test('한계: Layer 없이 이미 배포된 함수를 keep으로 두면 Layer가 연결되지 않는다', async () => {
    const state = { ...currentState(), SafetyInfoFunction: undefined };
    const result = deploy(await load({ dev: {} }), state);
    expect(result.SafetyInfoFunction).toBeUndefined();
  });
});

describe('저장소의 고정표 (layers/data-access/pins.json)', () => {
  // #49: GET /user/stats의 누적값 무결성 검사(DynamoWalkLog.getStats)를 쓰려면 UserActivityFunction도 승격한다.
  // #52(D1): 업무 Route를 받는 CourseCatalog(S3GpxStore·getMany)와 Identity(AuthToken·PasswordCredential 등)도
  // 베이스라인 이후 추가된 Layer 어댑터를 쓰므로 발행본으로 올린다. SafetyInfo는 SafetyCache만 써서 keep이다.
  // #53(D3): 지운 Auth·Courses·User 함수의 고정은 고정표에서도 뺐다(남기면 설정 단계에서 실패한다).
  const PROMOTED = ['UserActivityFunction', 'CourseCatalogFunction', 'IdentityFunction'];
  const KEPT = CONSUMERS.filter((name) => !PROMOTED.includes(name));

  test('UserActivity·CourseCatalog·Identity만 명시 published이고, SafetyInfo는 기본값 keep이다', () => {
    const { stages } = JSON.parse(fs.readFileSync(PINS_FILE, 'utf8'));
    const published = Object.fromEntries(PROMOTED.map((n) => [n, 'published']));
    expect(stages).toEqual({ dev: published, production: published });
    expect(KEPT).toEqual(['SafetyInfoFunction', 'IdentityPostConfirmationFunction']);
    for (const name of LEGACY_FUNCTIONS) {
      expect(stages.dev).not.toHaveProperty(name);
      expect(stages.production).not.toHaveProperty(name);
    }
  });

  test.each(['dev', 'production'])('%s에 배포하면 SafetyInfo는 이전 버전 유지, 3개는 발행본 연결', async (stage) => {
    const config = await loadSstConfig({ stage });
    expect(Object.keys(config.functions).sort()).toEqual([...CONSUMERS].sort());
    const result = deploy(config, currentState());
    for (const name of KEPT) expect(result[name]).toEqual([OLD]);
    for (const name of PROMOTED) expect(result[name]).toEqual([PUBLISHED]);
  });

  test('고정표는 Layer 아카이브 밖에 있어 고정만 바꿔도 새 Layer 버전을 발행하지 않는다', async () => {
    expect(path.relative(LAYER_DIR, PINS_FILE).startsWith('..')).toBe(true);
    const base = await load({ dev: {} });
    const promoted = await load({ dev: { CourseCatalogFunction: 3 } });
    expect(promoted.layers).toEqual(base.layers);
    expect(promoted.layerOptions).toEqual(base.layerOptions);
  });

  test('이전 버전을 지우지 않도록 Layer에 retainOnDelete를 건다 (provider 속성은 바꾸지 않는다)', async () => {
    const { layers, layerOptions } = await loadSstConfig();
    expect(layerOptions.DataAccessLayer).toEqual({ retainOnDelete: true });
    expect(layers.DataAccessLayer).not.toHaveProperty('skipDestroy');
  });

  test('발행 버전 번호를 배포 출력으로 남겨, 고정 번호를 추측하지 않게 한다', async () => {
    const { outputs } = await loadSstConfig();
    expect(outputs.dataAccessLayerVersion).toBe('version:DataAccessLayer');
  });
});

describe('함수 하나의 승격과 복귀', () => {
  test.each(CONSUMERS)('%s만 published로 올리면 다른 3개 함수는 그대로다', async (target) => {
    const state = currentState();
    const result = deploy(await load({ dev: { [target]: 'published' } }), state);
    const changed = CONSUMERS.filter((n) => JSON.stringify(result[n]) !== JSON.stringify(state[n]));
    expect(changed).toEqual([target]);
    expect(result[target]).toEqual([PUBLISHED]);
  });

  test.each(CONSUMERS)('%s만 번호로 승격하면 다른 3개 함수와 Route·IAM·환경 변수는 그대로다', async (target) => {
    const state = currentState();
    const base = await load({ dev: {} });
    const promoted = await load({ dev: { [target]: 9 } });
    const result = deploy(promoted, state);
    const changed = CONSUMERS.filter((n) => JSON.stringify(result[n]) !== JSON.stringify(state[n]));
    expect(changed).toEqual([target]);
    expect(result[target]).toEqual([pinned(9)]);
    expect(withoutLayers(promoted)).toEqual(withoutLayers(base));
  });

  test('승격한 함수를 이전 번호로 되돌리면 그 함수만 바뀐다', async () => {
    const state = { ...currentState(), CourseCatalogFunction: [pinned(5)] };
    const result = deploy(await load({ dev: { CourseCatalogFunction: 4 } }), state);
    expect(result).toEqual({ ...state, CourseCatalogFunction: [pinned(4)] });
  });

  test('번호 고정을 keep으로 바꾸면 마지막으로 배포한 번호를 유지한다', async () => {
    const state = { ...currentState(), IdentityFunction: [pinned(2)] };
    const result = deploy(await load({ dev: { IdentityFunction: 'keep' } }), state);
    expect(result).toEqual(state);
  });

  test('고정은 stage별이다: dev 승격은 production 설정에 영향을 주지 않는다', async () => {
    const prod = await load({ dev: { CourseCatalogFunction: 7 } }, 'production');
    expect(prod.functions.CourseCatalogFunction.layers).toEqual([PUBLISHED]);
    expect(keepsLayers(prod.functions.CourseCatalogFunction)).toBe(true);
  });
});

describe('잘못된 고정표는 배포 설정 단계에서 실패한다', () => {
  test.each([
    ['Layer를 쓰지 않는 함수 이름', { HealthFunction: 3 }, /data-access Layer를 쓰는 함수가 아니다/],
    ['오타 난 함수 이름', { CourseFunction: 3 }, /data-access Layer를 쓰는 함수가 아니다/],
    ...LEGACY_FUNCTIONS.map((name) => [
      `#53에서 지운 함수 ${name}`,
      { [name]: 'published' },
      /data-access Layer를 쓰는 함수가 아니다/,
    ]),
    ['0', { CourseCatalogFunction: 0 }, /"keep", "published" 또는 양의 정수/],
    ['음수', { CourseCatalogFunction: -1 }, /"keep", "published" 또는 양의 정수/],
    ['소수', { CourseCatalogFunction: 1.5 }, /"keep", "published" 또는 양의 정수/],
    ['숫자 문자열', { CourseCatalogFunction: '7' }, /"keep", "published" 또는 양의 정수/],
    ['"latest"', { CourseCatalogFunction: 'latest' }, /"keep", "published" 또는 양의 정수/],
    ['null', { CourseCatalogFunction: null }, /"keep", "published" 또는 양의 정수/],
  ])('%s', async (_label, stagePins, message) => {
    await expect(load({ dev: stagePins })).rejects.toThrow(message);
  });
});
