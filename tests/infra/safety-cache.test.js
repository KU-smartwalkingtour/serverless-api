/**
 * #63 (D15, SR2): SAFETY_CACHE 테이블과 권한을 sst.config.ts에서 확인한다. AWS·SST 없이 설정만 읽는다.
 *
 * - production 외 stage: TTL이 켜진 ku-swt-<stage>-SAFETY_CACHE 테이블을 만든다.
 * - Weather, Medical만 이 테이블의 GetItem/PutItem 권한과 SAFETY_CACHE_TABLE_NAME을 받는다.
 * - production: 운영 테이블은 Terraform 관리 대상이고 아직 없으므로 테이블·환경 변수·권한을 두지 않는다
 *   (캐시 없이 기한·재시도·차단만 동작).
 */
const { loadSstConfig } = require('../helpers/load-sst-config');

const CACHE_FUNCTIONS = ['MedicalFunction', 'WeatherFunction'];

const safetyCacheStatements = (fn) =>
  fn.permissions.filter(({ resources }) =>
    resources.some((arn) => String(arn).includes('SAFETY_CACHE')),
  );

test.each(['dev', 'personal-stage'])(
  '%s: TTL이 켜진 stage 전용 SAFETY_CACHE 테이블',
  async (stage) => {
    const { tables } = await loadSstConfig({ stage });
    expect(tables.SafetyCacheTable.args).toEqual({
      fields: { cache_key: 'string' },
      primaryIndex: { hashKey: 'cache_key' },
      ttl: 'ttl',
      transform: { table: { name: `ku-swt-${stage}-SAFETY_CACHE` } },
    });
  },
);

test('dev: Weather, Medical만 SAFETY_CACHE를 GetItem/PutItem 한다', async () => {
  const { functions, tables } = await loadSstConfig({ stage: 'dev' });
  const { name, arn } = tables.SafetyCacheTable;

  for (const [fnName, fn] of Object.entries(functions)) {
    if (CACHE_FUNCTIONS.includes(fnName)) {
      expect(fn.environment.SAFETY_CACHE_TABLE_NAME).toBe(name);
      expect(safetyCacheStatements(fn)).toEqual([
        { actions: ['dynamodb:GetItem', 'dynamodb:PutItem'], resources: [arn] },
      ]);
    } else {
      expect(fn.environment).not.toHaveProperty('SAFETY_CACHE_TABLE_NAME');
      expect(safetyCacheStatements(fn)).toEqual([]);
    }
  }
});

test('production: SAFETY_CACHE 테이블·환경 변수·권한이 없다 (캐시 꺼짐)', async () => {
  const { functions, tables } = await loadSstConfig({ stage: 'production' });
  expect(tables).toEqual({});
  for (const fn of Object.values(functions)) {
    expect(fn.environment).not.toHaveProperty('SAFETY_CACHE_TABLE_NAME');
    expect(safetyCacheStatements(fn)).toEqual([]);
  }
});
