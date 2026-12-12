/**
 * #62, #115 (PORT_CONTRACTS.md 1절): 의존 방향 확인 (AGENTS.md 3절, DIP).
 * domain/, application/, ports/는 axios와 @aws-sdk를 import하지 않는다. 외부 호출은 adapters/에만 있다.
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '../../../services/safety-info');

const filesIn = (dir) =>
  fs
    .readdirSync(dir, { withFileTypes: true })
    .flatMap((e) => (e.isDirectory() ? filesIn(path.join(dir, e.name)) : [path.join(dir, e.name)]))
    .filter((p) => p.endsWith('.js'));

const imports = (file) =>
  [...fs.readFileSync(file, 'utf8').matchAll(/require\s*\(\s*['"]([^'"]+)['"]\s*\)/g)].map(
    (m) => m[1],
  );

const FORBIDDEN = /^(axios|@aws-sdk\/)/;

const services = fs
  .readdirSync(path.dirname(ROOT), { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && entry.name !== 'safety-info')
  .flatMap((entry) => ['domain', 'application'].map((layer) => path.join('..', entry.name, layer)))
  .filter((dir) => fs.existsSync(path.join(ROOT, dir)));

test.each([
  'domain',
  'application',
  'ports',
  'http',
  '../../layers/data-access/nodejs/ports',
  ...services,
])('%s/는 axios와 @aws-sdk를 import하지 않는다', (layer) => {
  const offenders = filesIn(path.join(ROOT, layer)).flatMap((file) =>
    imports(file)
      .filter((m) => FORBIDDEN.test(m))
      .map((m) => `${path.relative(ROOT, file)} → ${m}`),
  );
  expect(offenders).toEqual([]);
});

test.each(['domain', 'application', ...services])(
  '%s/는 구체 어댑터를 import하지 않는다',
  (layer) => {
    const offenders = filesIn(path.join(ROOT, layer)).flatMap((file) =>
      imports(file)
        .filter((m) => m.includes('/adapters/'))
        .map((m) => `${path.relative(ROOT, file)} → ${m}`),
    );
    expect(offenders).toEqual([]);
  },
);

test('axios는 adapters/ 안에서만 쓴다', () => {
  const users = filesIn(ROOT)
    .filter((file) => imports(file).includes('axios'))
    .map((file) => path.relative(ROOT, file).split(path.sep).join('/'));
  expect(users.every((p) => p.startsWith('adapters/'))).toBe(true);
  expect(users.sort()).toEqual([
    'adapters/kma/KmaAdapter.js',
    'adapters/nmc/NmcAdapter.js',
    'adapters/open-meteo/OpenMeteoAdapter.js',
  ]);
});
