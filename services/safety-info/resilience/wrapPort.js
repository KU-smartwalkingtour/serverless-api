const { PORTS } = require('../ports');

/**
 * 같은 Provider 포트를 구현하는 래퍼를 만든다(P4 1절). 포트의 각 메서드를 around로 감싼다.
 *
 * around(call, arg, options): call(opts)는 안쪽 Provider의 같은 메서드를 (arg, opts)로 부른다.
 *
 * @param {keyof typeof PORTS} portName
 * @param {object} inner 안쪽 Provider
 * @param {(call: (opts: object) => Promise<any>, arg: any, options: object) => Promise<any>} around
 */
const wrapPort = (portName, inner, around) => {
  const wrapper = {};
  for (const method of PORTS[portName]) {
    wrapper[method] = (arg, options = {}) =>
      around((opts) => inner[method](arg, opts), arg, options);
  }
  return wrapper;
};

module.exports = { wrapPort };
