#!/usr/bin/env node
/**
 * #141: 로컬 개발·테스트용 모듈 링크를 만든다 (yarn install의 postinstall).
 *
 * node_modules/data-access → layers/data-access/nodejs
 *
 * 배포 번들은 이 링크를 쓰지 않는다. Lambda에서는 data-access Layer가
 * /opt/nodejs/node_modules/data-access로 제공된다(sst.config.ts). 로컬의 Jest와 `sst dev`만
 * `require('data-access/...')`를 이 링크로 찾는다.
 *
 * 예전 postinstall은 `ln -s`였다. Windows Git Bash의 `ln -s`는 링크 대신 복사본을 만들고,
 * 없는 src/models에서 실패해 `&&` 사슬이 멈춰 data-access 링크가 생기지 않았다.
 * 여기서는 fs.symlinkSync(..., 'junction')을 쓴다. Windows에서는 관리자 권한 없이 junction이,
 * macOS·Linux에서는 type이 무시되어 디렉터리 symlink가 만들어진다.
 */
const fs = require('fs');
const path = require('path');

const DEFAULT_LINKS = [
  { name: 'data-access', target: path.join('layers', 'data-access', 'nodejs') },
];

const sameRealPath = (a, b) => {
  try {
    return fs.realpathSync(a) === fs.realpathSync(b);
  } catch {
    return false;
  }
};

/**
 * linkPath에 있는 기존 항목을 지운다. 링크는 링크만 지우고 대상은 건드리지 않는다.
 * 복사본 폴더(예전 Windows 설치의 결과)는 폴더째 지운다.
 */
const removeExisting = (linkPath, targetPath) => {
  let stat;
  try {
    stat = fs.lstatSync(linkPath);
  } catch (err) {
    if (err.code === 'ENOENT') return;
    throw err;
  }

  // junction·symlink: 링크 자체만 지운다. 대상 폴더 내용은 남는다.
  // 링크로 인식되지 않아도 실제 경로가 대상과 같으면 링크로 보고 rmdir만 한다.
  if (stat.isSymbolicLink() || (stat.isDirectory() && sameRealPath(linkPath, targetPath))) {
    try {
      fs.unlinkSync(linkPath);
    } catch (err) {
      if (err.code !== 'EPERM' && err.code !== 'EISDIR') throw err;
      fs.rmdirSync(linkPath);
    }
    return;
  }

  fs.rmSync(linkPath, { recursive: true, force: true });
};

/**
 * @param {object} [options]
 * @param {string} [options.root] 저장소 루트
 * @param {{name: string, target: string}[]} [options.links] node_modules 아래 이름과 루트 기준 대상
 * @param {(message: string) => void} [options.log]
 * @returns {{name: string, status: 'linked' | 'skipped'}[]}
 */
const linkLocalModules = ({
  root = path.resolve(__dirname, '..'),
  links = DEFAULT_LINKS,
  log = (message) => console.log(message),
} = {}) => {
  const nodeModules = path.join(root, 'node_modules');
  fs.mkdirSync(nodeModules, { recursive: true });

  return links.map(({ name, target }) => {
    const targetPath = path.join(root, target);
    const linkPath = path.join(nodeModules, name);

    if (!fs.existsSync(targetPath)) {
      log(`[link-local-modules] 건너뜀: ${target} 없음`);
      return { name, status: 'skipped' };
    }

    removeExisting(linkPath, targetPath);
    // 상대 경로를 넘긴다. POSIX는 상대 symlink가 되고, Windows junction은 Node가 절대 경로로 바꾼다.
    fs.symlinkSync(path.relative(nodeModules, targetPath), linkPath, 'junction');
    log(`[link-local-modules] node_modules/${name} → ${target.split(path.sep).join('/')}`);
    return { name, status: 'linked' };
  });
};

if (require.main === module) {
  try {
    linkLocalModules();
  } catch (err) {
    console.error(`[link-local-modules] 실패: ${err.message}`);
    process.exit(1);
  }
}

module.exports = { linkLocalModules, DEFAULT_LINKS };
