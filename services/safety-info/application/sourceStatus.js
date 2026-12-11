/**
 * 출처별 상태 (#64, D16, P4 2.3절)
 * - ok: 외부 또는 유효한 캐시에서 받은 값
 * - stale: 외부가 실패해 만료됐거나 지난 시각 칸의 캐시 값을 대신 줬다
 * - unavailable: 외부도 캐시도 없다
 */
const SOURCE_STATUS = Object.freeze({ OK: 'ok', STALE: 'stale', UNAVAILABLE: 'unavailable' });

/**
 * Provider 호출 하나를 부르고 출처 상태를 함께 돌려준다. 실패는 던진다.
 * invoke는 ProviderCallOptions를 받아 Provider 메서드를 부른다.
 *
 * @template T
 * @param {(options: import('../ports').ProviderCallOptions) => Promise<T>} invoke
 * @returns {Promise<{ value: T, status: 'ok'|'stale' }>}
 */
const callSource = async (invoke) => {
  let stale = false;
  const value = await invoke({
    onStale: () => {
      stale = true;
    },
  });
  return { value, status: stale ? SOURCE_STATUS.STALE : SOURCE_STATUS.OK };
};

/**
 * 여러 출처를 함께 부를 때 쓴다. 실패해도 던지지 않고 unavailable과 오류를 돌려준다.
 * @template T
 * @param {(options: import('../ports').ProviderCallOptions) => Promise<T>} invoke
 * @returns {Promise<{ value: T|null, status: 'ok'|'stale'|'unavailable', error?: Error }>}
 */
const settleSource = async (invoke) => {
  try {
    return await callSource(invoke);
  } catch (error) {
    return { value: null, status: SOURCE_STATUS.UNAVAILABLE, error };
  }
};

module.exports = { SOURCE_STATUS, callSource, settleSource };
