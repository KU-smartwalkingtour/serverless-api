/**
 * 계약 테스트 묶음이 함께 쓰는 도구.
 *
 * 구현마다 하네스(harness)를 만들어 주는 함수를 받는다. 하네스는 { store, inspect?, simulate?, cleanup? }
 * 모양이며, 테스트마다 새로 만든다. 저장소 상태가 테스트 사이에 새지 않게 하기 위해서다.
 *
 */
const DYNAMO_ONLY = '[DynamoDB 전용]';

// 구현 종류 누락이나 오타로 필수 검사가 조용히 생략되는 것을 막는다.
const testForDynamo = (adapter) => {
  if (adapter === 'memory') return test.skip;
  if (adapter === 'dynamo') return test;
  throw new Error("계약 검사에 'memory' 또는 'dynamo'를 지정하세요.");
};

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

module.exports = { DYNAMO_ONLY, testForDynamo, useHarness, findStorageStyleKeys };
