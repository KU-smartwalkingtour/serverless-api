/**
 * #63, #107 (D15, SR2) · #53 (D3): SAFETY_CACHE 테이블과 권한을 sst.config.ts에서 확인한다. AWS·SST 없이 설정만 읽는다.
 *
 * - production을 포함한 모든 stage: TTL이 켜진 ku-swt-<stage>-SAFETY_CACHE 테이블을 만든다.
 *   캐시는 지워져도 다시 채워지는 데이터라서 운영 원본 테이블과 달리 SST가 관리한다(#107).
 * - SafetyInfoFunction만 이 테이블의 GetItem/PutItem 권한과 SAFETY_CACHE_TABLE_NAME을 받는다.
 *   기존 Weather·Medical 함수는 #53에서 지웠다.
 */
const { loadSstConfig } = require('../helpers/load-sst-config');

const STAGES = ['dev', 'personal-stage', 'production'];
const CACHE_FUNCTIONS = ['SafetyInfoFunction'];

const safetyCacheStatements = (fn) =>
  fn.permissions.filter(({ resources }) =>
    resources.some((arn) => String(arn).includes('SAFETY_CACHE')),
  );

test.each(STAGES)('%s: TTL이 켜진 stage 전용 SAFETY_CACHE 테이블', async (stage) => {
  const { tables } = await loadSstConfig({ stage });
  expect(tables.SafetyCacheTable.args).toEqual({
    fields: { cache_key: 'string' },
    primaryIndex: { hashKey: 'cache_key' },
    ttl: 'ttl',
    transform: { table: { name: `ku-swt-${stage}-SAFETY_CACHE` } },
  });
});

test.each(STAGES)('%s: SafetyInfo만 SAFETY_CACHE를 GetItem/PutItem 한다', async (stage) => {
  const { functions, tables } = await loadSstConfig({ stage });
  const { name, arn } = tables.SafetyCacheTable;

  expect(functions).not.toHaveProperty('WeatherFunction');
  expect(functions).not.toHaveProperty('MedicalFunction');
  expect(Object.keys(functions)).toEqual(expect.arrayContaining(CACHE_FUNCTIONS));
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

test.each(STAGES)('%s: SafetyInfo의 권한은 SAFETY_CACHE 하나뿐이다', async (stage) => {
  const { functions, tables } = await loadSstConfig({ stage });
  expect(functions.SafetyInfoFunction.permissions).toEqual([
    { actions: ['dynamodb:GetItem', 'dynamodb:PutItem'], resources: [tables.SafetyCacheTable.arn] },
  ]);
});

test('production: SST가 만드는 테이블은 SAFETY_CACHE 하나뿐이다 (운영 원본 테이블은 Terraform 참조)', async () => {
  const { tables } = await loadSstConfig({ stage: 'production' });
  expect(Object.keys(tables)).toEqual(['SafetyCacheTable']);
});
