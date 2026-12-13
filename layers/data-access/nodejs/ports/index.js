/** PORT_CONTRACTS.md 1·2절 · #115 · #49. 함수별로 조립하는 메서드만 검증할 수도 있다. */
const PORTS = Object.freeze({
  CourseStore: require('./CourseStore').METHODS,
  GpxStore: require('./GpxStore').METHODS,
  UserCourseStore: require('./UserCourseStore').METHODS,
  UserProfileStore: require('./UserProfileStore').METHODS,
  WalkLog: require('./WalkLog').METHODS,
  SafetyCache: require('./SafetyCache').METHODS,
  UserLocationStore: require('./UserLocationStore').METHODS,
  AuthTokenStore: require('./AuthTokenStore').METHODS,
  PasswordCredentialStore: require('./PasswordCredentialStore').METHODS,
});

function assertImplements(portName, impl, methods = PORTS[portName]) {
  if (!Object.hasOwn(PORTS, portName)) throw new TypeError(`알 수 없는 포트: ${portName}`);
  const missing = methods.filter(
    (method) => !PORTS[portName].includes(method) || typeof impl?.[method] !== 'function',
  );
  if (missing.length) throw new TypeError(`${portName} 구현에 ${missing.join(', ')}가 없다`);
  return impl;
}

module.exports = { PORTS, assertImplements };
