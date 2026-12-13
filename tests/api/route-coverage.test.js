/**
 * #40: sst.config.ts의 30개 Route가 모두 응답 스냅샷을 갖는지 확인한다.
 *
 * - Route 목록은 sst.config.ts를 AWS 없이 평가해 뽑는다(tests/helpers/load-sst-config.js).
 * - 스냅샷 이름이 `<routeKey> <테스트 이름> N` 꼴이므로, 커밋된 .snap 파일에서 routeKey로 시작하는 항목을 찾는다.
 * - Route 표 자체도 스냅샷으로 남겨, Route 추가·삭제·함수 재배치가 드러나게 한다.
 * - #52(D1): 대상은 도메인 Lambda 4개와 인라인 3개이고, 경로·인증 여부는 #52 이전 표와 같아야 한다.
 */
const fs = require('fs');
const path = require('path');

const { loadSstConfig } = require('../helpers/load-sst-config');

const SNAP_DIR = path.join(__dirname, '__snapshots__');

const snapshotNames = () =>
  fs
    .readdirSync(SNAP_DIR)
    .filter((name) => name.endsWith('.test.js.snap') && name !== 'route-coverage.test.js.snap')
    .map((name) => path.join(SNAP_DIR, name))
    .flatMap((file) =>
      [...fs.readFileSync(file, 'utf8').matchAll(/^exports\[`(.+) \d+`\] = /gm)].map((m) => m[1]),
    );

let routes;

beforeAll(async () => {
  ({ routes } = await loadSstConfig());
});

test('sst.config.ts에 Route가 30개 있다', () => {
  expect(routes).toHaveLength(30);
});

/**
 * #52 이전(#40·#116) Route 표의 경로와 인증 여부. 도메인 재편은 대상 함수만 바꾸고
 * 경로·순서·JWT 인가 여부는 그대로 둔다(CON-2).
 */
const ROUTES_BEFORE_52 = [
  ['POST /auth/register', false],
  ['POST /auth/login', false],
  ['POST /auth/refresh-token', false],
  ['POST /auth/forgot-password/send', false],
  ['POST /auth/forgot-password/verify', false],
  ['POST /auth/logout', true],
  ['GET /weather', true],
  ['GET /weather/summary', true],
  ['GET /weather/airquality', true],
  ['GET /courses/home', true],
  ['GET /courses/course', true],
  ['GET /courses/{courseId}', true],
  ['GET /courses/{courseId}/coordinates', true],
  ['GET /user/profile', true],
  ['PATCH /user/settings', true],
  ['PATCH /user/password', true],
  ['DELETE /user/withdraw', true],
  ['PUT /user/coordinates', true],
  ['GET /user/stats', true],
  ['POST /user/stats/walk', true],
  ['GET /user/courses/saved-courses', true],
  ['PUT /user/courses/saved-courses/{courseId}', true],
  ['DELETE /user/courses/saved-courses/{courseId}', true],
  ['GET /user/courses/recent-courses', true],
  ['PUT /user/courses/recent-courses/{courseId}', true],
  ['DELETE /user/courses/recent-courses/{courseId}', true],
  ['GET /medical/search', true],
  ['GET /health', false],
  ['GET /api-docs', false],
  ['GET /api-docs/json', false],
];

/** #52(D1): 대상은 도메인 Lambda 4개와 상태·문서 인라인 Lambda 3개뿐이다. */
const TARGETS = [
  'CourseCatalogFunction',
  'UserActivityFunction',
  'IdentityFunction',
  'SafetyInfoFunction',
  'src/functions/health/index.handler',
  'src/functions/docs/index.handler',
  'src/functions/docs/json.handler',
];

test('30개 Route의 경로와 인증 여부가 #52 이전과 완전히 같다', () => {
  expect(routes.map(({ routeKey, auth }) => [routeKey, auth])).toEqual(ROUTES_BEFORE_52);
});

test('Route 표 (경로·대상 함수·인증 여부): 도메인 Lambda 4개와 인라인 3개만 대상이다', () => {
  const table = routes.map(({ routeKey, functionName, handler, auth }) => ({
    routeKey,
    target: functionName || handler,
    auth,
  }));
  expect([...new Set(table.map(({ target }) => target))].sort()).toEqual([...TARGETS].sort());
  expect(table).toMatchSnapshot();
});

test('모든 Route에 응답 스냅샷이 1개 이상 있다', () => {
  const names = snapshotNames();
  const missing = routes
    .map((r) => r.routeKey)
    .filter((routeKey) => !names.some((name) => name.startsWith(`${routeKey} `)));
  expect(missing).toEqual([]);
});
