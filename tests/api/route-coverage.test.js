/**
 * #40: sst.config.ts의 30개 Route가 모두 응답 스냅샷을 갖는지 확인한다.
 *
 * - Route 목록은 sst.config.ts를 AWS 없이 평가해 뽑는다(tests/helpers/load-sst-config.js).
 * - 스냅샷 이름이 `<routeKey> <테스트 이름> N` 꼴이므로, 커밋된 .snap 파일에서 routeKey로 시작하는 항목을 찾는다.
 * - Route 표 자체도 스냅샷으로 남겨, Route 추가·삭제·함수 재배치(#52)가 드러나게 한다.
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

test('Route 표가 바뀌지 않았다 (경로·대상 함수·인증 여부)', () => {
  // #116에서 허용한 네 쌍만 #40의 표로 환산한다. 실제 대상과 JWT는 인프라 테스트에서도 검증한다.
  const migrations = {
    'GET /courses/home': ['CourseCatalogFunction', 'CoursesFunction'],
    'GET /user/stats': ['UserActivityFunction', 'UserFunction'],
    'GET /user/profile': ['IdentityFunction', 'UserFunction'],
    'GET /weather': ['SafetyInfoFunction', 'WeatherFunction'],
  };
  const originalTarget = (routeKey, target) => {
    const migration = migrations[routeKey];
    if (!migration) return target;
    expect(target).toBe(migration[0]);
    return migration[1];
  };
  expect(
    routes.map(({ routeKey, functionName, handler, auth }) => ({
      routeKey,
      target: originalTarget(routeKey, functionName || handler),
      auth,
    })),
  ).toMatchSnapshot();
});

test('모든 Route에 응답 스냅샷이 1개 이상 있다', () => {
  const names = snapshotNames();
  const missing = routes
    .map((r) => r.routeKey)
    .filter((routeKey) => !names.some((name) => name.startsWith(`${routeKey} `)));
  expect(missing).toEqual([]);
});
