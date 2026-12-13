/**
 * #141: postinstall 링크 스크립트가 OS와 기존 상태에 관계없이
 * node_modules/data-access를 layers/data-access/nodejs로 연결하는지 확인한다.
 *
 * 저장소의 node_modules는 건드리지 않는다. OS 임시 폴더에 가짜 저장소를 만들어 검사한다.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const { linkLocalModules, DEFAULT_LINKS } = require('../../scripts/link-local-modules');

const TARGET = path.join('layers', 'data-access', 'nodejs');
const MARKER = path.join('ports', 'index.js');

let root;
const linkPath = () => path.join(root, 'node_modules', 'data-access');
const targetPath = () => path.join(root, TARGET);
const run = () => linkLocalModules({ root, log: () => {} });

const expectLinkedToTarget = () => {
  const stat = fs.lstatSync(linkPath());
  expect(stat.isSymbolicLink()).toBe(true);
  expect(fs.realpathSync(linkPath())).toBe(fs.realpathSync(targetPath()));
  expect(fs.readFileSync(path.join(linkPath(), MARKER), 'utf8')).toBe('module.exports = {};\n');
};

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'link-local-modules-'));
  fs.mkdirSync(path.join(targetPath(), 'ports'), { recursive: true });
  fs.writeFileSync(path.join(targetPath(), MARKER), 'module.exports = {};\n');
});

afterEach(() => {
  // 링크를 먼저 끊고 지운다. 링크를 따라가 대상을 지우는 일을 피한다.
  try {
    if (fs.lstatSync(linkPath()).isSymbolicLink()) fs.unlinkSync(linkPath());
  } catch {
    // 링크가 없으면 그대로 둔다.
  }
  fs.rmSync(root, { recursive: true, force: true });
});

describe('linkLocalModules (#141)', () => {
  test('기본 링크는 data-access 하나다 (쓰이지 않는 models·utils·services·config는 만들지 않는다)', () => {
    expect(DEFAULT_LINKS.map((l) => l.name)).toEqual(['data-access']);
    expect(DEFAULT_LINKS[0].target).toBe(TARGET);
  });

  test('node_modules가 없어도 만들고 data-access를 연결한다', () => {
    expect(run()).toEqual([{ name: 'data-access', status: 'linked' }]);
    expectLinkedToTarget();
  });

  test('예전 Windows 설치가 남긴 복사본 폴더를 링크로 바꾼다', () => {
    fs.mkdirSync(path.join(linkPath(), 'stale'), { recursive: true });
    fs.writeFileSync(path.join(linkPath(), 'stale', 'old.js'), '');

    run();

    expectLinkedToTarget();
    expect(fs.existsSync(path.join(linkPath(), 'stale'))).toBe(false);
    expect(fs.existsSync(path.join(targetPath(), MARKER))).toBe(true);
  });

  test('다른 곳을 가리키는 기존 링크를 바꾸고, 그 링크의 대상은 지우지 않는다', () => {
    const elsewhere = path.join(root, 'elsewhere');
    fs.mkdirSync(elsewhere);
    fs.writeFileSync(path.join(elsewhere, 'keep.js'), '');
    fs.mkdirSync(path.join(root, 'node_modules'));
    fs.symlinkSync(elsewhere, linkPath(), 'junction');

    run();

    expectLinkedToTarget();
    expect(fs.existsSync(path.join(elsewhere, 'keep.js'))).toBe(true);
  });

  test('두 번 실행해도 같은 링크를 유지하고 대상 내용을 지우지 않는다', () => {
    run();
    run();

    expectLinkedToTarget();
  });

  test('대상 폴더가 없으면 실패하지 않고 건너뛴다', () => {
    fs.rmSync(path.join(root, 'layers'), { recursive: true, force: true });

    expect(run()).toEqual([{ name: 'data-access', status: 'skipped' }]);
    expect(fs.existsSync(linkPath())).toBe(false);
  });
});
