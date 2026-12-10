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

const TESTS_DIR = path.resolve(__dirname, '..');

const findSnapFiles = (dir) =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return findSnapFiles(full);
    return entry.name.endsWith('.snap') ? [full] : [];
  });

const snapshotNames = () =>
  findSnapFiles(TESTS_DIR).flatMap((file) =>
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
  expect(
    routes.map(({ routeKey, functionName, handler, auth }) => ({
      routeKey,
      target: functionName || handler,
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
