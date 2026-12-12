/**
 * API 응답 스냅샷 하네스 (#40, CRN-1).
 *
 * - 핸들러에 API Gateway HTTP API(payload v2.0) 이벤트를 그대로 넣어 실행한다.
 * - AWS SDK는 각 테스트 파일이 aws-sdk-client-mock으로, 외부 API(axios)는 jest.mock으로 바꿔 끼운다.
 * - 시계를 고정해 응답의 timestamp·updated_at 같은 값이 실행마다 같게 한다.
 *
 * 이 파일은 핸들러보다 먼저 require해야 한다. 서비스 모듈이 불러올 때 읽는 환경 변수를 여기서 정한다.
 */

// 테스트용 가짜 값. 실제 키가 아니며 .env를 읽지 않는다.
const TEST_ENV = {
  COURSE_DATA_TABLE_NAME: 'local-COURSE_DATA_TABLE',
  USER_TABLE_NAME: 'local-USER_TABLE',
  USER_COURSE_TABLE_NAME: 'local-USER_COURSE_TABLE',
  LOG_LEVEL: 'silent',
  COGNITO_USER_POOL_ID: 'ap-northeast-2_TESTPOOL',
  COGNITO_CLIENT_ID: 'test-client-id',
  KMA_API_KEY: 'test-kma-key',
  NMC_HOSPITAL_ENDPOINT: 'http://medical.example.test/hospInfoServicev2',
  NMC_HOSPITAL_KEY: 'test-nmc-key',
};
Object.assign(process.env, TEST_ENV);

const USER_ID = 'test-user-sub';

// KST 2026-12-01 12:00
const FIXED_NOW = new Date('2026-12-01T03:00:00.000Z');

// Date만 고정한다. 타이머·nextTick까지 가짜로 바꾸면 SDK mock과 bcrypt의 비동기 처리가 멈춘다.
const useFixedClock = () => {
  beforeAll(() => {
    jest.useFakeTimers({
      now: FIXED_NOW,
      doNotFake: [
        'hrtime',
        'nextTick',
        'performance',
        'queueMicrotask',
        'requestAnimationFrame',
        'cancelAnimationFrame',
        'requestIdleCallback',
        'cancelIdleCallback',
        'setImmediate',
        'clearImmediate',
        'setInterval',
        'clearInterval',
        'setTimeout',
        'clearTimeout',
      ],
    });
  });
  afterAll(() => {
    jest.useRealTimers();
  });
};

const fillPath = (path, pathParameters = {}) =>
  path.replace(/\{(\w+)\}/g, (_m, name) => encodeURIComponent(pathParameters[name] ?? ''));

/**
 * routeKey('GET /courses/{courseId}')에서 HTTP API v2 이벤트를 만든다.
 * - userId: JWT Authorizer가 넣는 claims.sub. null이면 authorizer 정보가 없는 이벤트(인증 없는 Route와 같다).
 * - body: 객체면 JSON 문자열로, 문자열이면 그대로 넣는다.
 */
const buildEvent = (
  routeKey,
  { pathParameters, query, body, headers = {}, userId = USER_ID } = {},
) => {
  const [method, path] = routeKey.split(' ');
  const rawPath = fillPath(path, pathParameters);
  const rawQueryString = query ? new URLSearchParams(query).toString() : '';

  const event = {
    version: '2.0',
    routeKey,
    rawPath,
    rawQueryString,
    headers: {
      accept: 'application/json',
      host: 'api.example.test',
      'user-agent': 'jest',
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...headers,
    },
    requestContext: {
      accountId: '000000000000',
      apiId: 'testapi',
      domainName: 'api.example.test',
      http: {
        method,
        path: rawPath,
        protocol: 'HTTP/1.1',
        sourceIp: '127.0.0.1',
        userAgent: 'jest',
      },
      requestId: 'test-request-id',
      routeKey,
      stage: '$default',
      time: '01/Dec/2026:03:00:00 +0000',
      timeEpoch: FIXED_NOW.getTime(),
    },
    isBase64Encoded: false,
  };

  if (query) event.queryStringParameters = { ...query };
  if (pathParameters) event.pathParameters = { ...pathParameters };
  if (body !== undefined) event.body = typeof body === 'string' ? body : JSON.stringify(body);
  if (userId) {
    event.requestContext.authorizer = {
      jwt: {
        claims: { sub: userId, email: 'walker@example.com', token_use: 'access' },
        scopes: null,
      },
    };
  }
  return event;
};

const isJson = (headers = {}) => {
  const contentType = headers['Content-Type'] || headers['content-type'] || '';
  return contentType.startsWith('application/json');
};

// 스냅샷용으로 응답을 정리한다. JSON 본문은 객체로 풀어 비교가 읽기 쉽게 한다.
const toSnapshot = (res) => ({
  statusCode: res.statusCode,
  headers: res.headers,
  body: isJson(res.headers) && typeof res.body === 'string' ? JSON.parse(res.body) : res.body,
});

const invoke = async (handler, routeKey, options) => {
  // Route별 스냅샷 이름과 실제 이벤트의 경로가 다르면 커버리지에 포함할 수 없다.
  const namedRoute = expect.getState().currentTestName.match(/^[A-Z]+ \/\S+/);
  if (namedRoute) expect(routeKey).toBe(namedRoute[0]);
  return toSnapshot(await handler(buildEvent(routeKey, options)));
};

const awsError = (name, message = name) => Object.assign(new Error(message), { name });

module.exports = {
  TEST_ENV,
  USER_ID,
  FIXED_NOW,
  useFixedClock,
  buildEvent,
  toSnapshot,
  invoke,
  awsError,
};
