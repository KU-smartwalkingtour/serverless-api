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

module.exports = { DYNAMO_ONLY, testForDynamo, useHarness };
