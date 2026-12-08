/**
 * 계약 테스트 묶음이 함께 쓰는 도구.
 *
 * 구현마다 하네스(harness)를 만들어 주는 함수를 받는다. 하네스는 { store, inspect?, simulate?, cleanup? }
 * 모양이며, 테스트마다 새로 만든다. 저장소 상태가 테스트 사이에 새지 않게 하기 위해서다.
 *
 * "DynamoDB 구현에서만 의미 있는 검사"는 능력(capability) 이름으로 표시한다.
 * describe*Contract(name, makeHarness, { supports: ['paging', ...] })처럼 구현이 지원한다고 밝힌
 * 능력의 검사만 실행하고, 나머지는 it.skip으로 건너뛴다. 건너뛴 검사도 jest 결과에 "skipped"로
 * 남으므로 어떤 검사가 아직 확인되지 않았는지 숨겨지지 않는다.
 */

const DYNAMO_ONLY = '[DynamoDB 전용]';

/**
 * 능력이 있으면 test, 없으면 test.skip을 돌려준다.
 * @param {string[]} supports 구현이 지원하는 능력 이름
 * @param {string} capability 이 검사에 필요한 능력 이름
 */
const testIfSupports = (supports, capability) => (supports.includes(capability) ? test : test.skip);

/**
 * 테스트마다 하네스를 만들고, 끝나면 cleanup을 부른다.
 * @param {(options?: object) => object | Promise<object>} makeHarness
 * @returns {(options?: object) => Promise<object>} 테스트 안에서 부르는 setup 함수
 */
const useHarness = (makeHarness) => {
  let created = [];

  afterEach(async () => {
    const harnesses = created;
    created = [];
    for (const harness of harnesses) {
      if (typeof harness.cleanup === 'function') {
        await harness.cleanup();
      }
    }
  });

  return async (options = {}) => {
    const harness = await makeHarness(options);
    created.push(harness);
    return harness;
  };
};

/**
 * 도메인 객체가 저장 속성 이름을 드러내지 않는지 확인할 때 쓴다.
 * 모든 키(중첩 포함)가 camelCase인지, PK·SK 같은 키 이름이 없는지 본다.
 * @returns {string[]} 규칙을 어긴 키 경로 목록
 */
const STORAGE_KEY_NAMES = new Set(['PK', 'SK', 'pk', 'sk', 'ttl']);
const CAMEL_CASE = /^[a-z][a-zA-Z0-9]*$/;

const findStorageStyleKeys = (value, path = '') => {
  if (Array.isArray(value)) {
    return value.flatMap((item, index) => findStorageStyleKeys(item, `${path}[${index}]`));
  }
  if (value === null || typeof value !== 'object') {
    return [];
  }
  return Object.entries(value).flatMap(([key, child]) => {
    const childPath = path ? `${path}.${key}` : key;
    const own = !CAMEL_CASE.test(key) || STORAGE_KEY_NAMES.has(key) ? [childPath] : [];
    return [...own, ...findStorageStyleKeys(child, childPath)];
  });
};

module.exports = { DYNAMO_ONLY, testIfSupports, useHarness, findStorageStyleKeys };
