/**
 * #50 (D7, P1 명세 6절): 서비스 의존성 규칙 검사기.
 *
 * 1. domain/, application/, ports/는 @aws-sdk/*, axios, 구체 어댑터, 조립 지점에 직접·간접으로 닿지 않는다.
 * 2. services/와 Layer에서 @aws-sdk/*, axios는 조립 지점과 adapters/에서만 import한다.
 * 3. 구체 어댑터는 조립 지점(ASSEMBLY)이 직접 import한다. src/utils 같은 다른 파일의 재수출을
 *    거쳐 가져오거나, 조립 지점이 아닌 파일이 import하면 실패한다.
 * 4. 조립 지점마다 실제로 쓰는 포트만 허용한다. 목록은 함수별 IAM 정책과 같게 관리한다(보고서 7.3).
 * 5. UserCourseStore를 일부만 쓰는 서비스는 허용 메서드만 부른다(USER_COURSE_METHODS).
 *    Identity는 getCounts와 탈퇴 정리 removeAllForUser만(#53, #59 · D12), CourseCatalog는 recordRecent만(#55 · D13) 쓴다.
 * 6. 검사를 우회하는 동적 로드(require(변수), import(변수), module.require 등)를 금지한다.
 *
 * 소스는 TypeScript 파서(JS 모드)로 AST를 만들어 읽는다. 주석은 AST에 없고, 문자열 안의 글자는
 * import가 아니다. 템플릿 리터럴 ${...} 안의 실제 require/import는 일반 호출과 같이 검사한다.
 */
const fs = require('fs');
const path = require('path');
const ts = require('typescript');

const ROOT = path.join(__dirname, '../..');
const LAYER = 'layers/data-access/nodejs';
const SCOPE = ['services', 'src', LAYER];
const ALIASES = {
  'data-access': LAYER,
  utils: 'src/utils',
  services: 'src/services',
  config: 'src/config',
};
const FORBIDDEN_PACKAGE = /^(axios|@aws-sdk\/)/;

const { PORTS } = require(path.join(ROOT, LAYER, 'ports'));
const KNOWN_PORTS = new Set([
  ...Object.keys(PORTS),
  'UserLocationStore',
  'AuthTokenStore',
  'IdentityProvider',
]);
const ADAPTER_PREFIX = /^(Dynamo|InMemory|S3|Cognito)/;

/**
 * 조립 지점 → 조립 가능한 Layer 포트(ports), 서비스 로컬 adapters/를 쓸 수 있는 서비스(services).
 * #52(D1): 도메인 Lambda 4개의 목록은 각 핸들러가 실제로 조립하는 포트와 같고, sst.config.ts의 함수별 IAM과 맞춘다.
 * #53(D3): 기존 src/functions 5개 핸들러와 그 임시 예외를 지웠다. 이 목록 밖 파일은 어댑터를 조립할 수 없고,
 * tests/infra/function-iam.test.js가 이 목록에서 유도한 함수별 IAM·환경 변수를 sst.config.ts와 대조한다.
 */
const ASSEMBLY = {
  // UserCourseStore는 recordRecent만 쓴다(규칙 5, #55).
  'services/course-catalog/handler.js': { ports: ['CourseStore', 'GpxStore', 'UserCourseStore'] },
  'services/user-activity/handler.js': {
    ports: ['CourseStore', 'UserCourseStore', 'WalkLog', 'UserLocationStore'],
  },
  // UserCourseStore는 getCounts와 removeAllForUser(#59 탈퇴 정리)만 쓴다(규칙 5).
  // #60: 비밀번호 변경이 Cognito ChangePassword로 바뀌어 PasswordCredentialStore를 뺐다.
  'services/identity/handler.js': {
    ports: ['UserProfileStore', 'UserCourseStore', 'AuthTokenStore'],
    services: ['identity'],
  },
  // #58 · D11: Cognito 가입 확인 트리거. 프로필 생성(UserProfileStore.create)만 한다.
  'services/identity-post-confirmation/handler.js': { ports: ['UserProfileStore'] },
  'services/safety-info/handler.js': { ports: ['SafetyCache'], services: ['safety-info'] },
  'services/safety-info/providers.js': { ports: ['SafetyCache'], services: ['safety-info'] },
};

/**
 * 규칙 5: 서비스 → UserCourseStore 중 부를 수 있는 메서드. 목록에 없는 서비스는 제한하지 않는다.
 * 함수별 IAM(USER_COURSE 권한)이 이 범위에 맞춰져 있다(tests/infra/function-iam.test.js).
 */
const USER_COURSE_METHODS = {
  identity: { name: 'Identity', methods: ['getCounts', 'removeAllForUser'] },
  'course-catalog': { name: 'CourseCatalog', methods: ['recordRecent'] },
};

/** 조립 지점이 아닌데 어댑터를 import하는 기존 예외(순수 함수만 사용). [파일, 어댑터] */
const ADAPTER_IMPORT_EXCEPTIONS = [
  [
    'services/safety-info/resilience/cacheKeys.js',
    'services/safety-info/adapters/kma/KmaAdapter.js',
  ],
];

const rel = (abs) => path.relative(ROOT, abs).split(path.sep).join('/');
const pkgOf = (dep) => (dep.startsWith('pkg:') ? dep.slice(4) : null);
const serviceOf = (file) => file.match(/^services\/([^/]+)\//)?.[1];
const isAdapter = (file) =>
  file.startsWith(`${LAYER}/adapters/`) || /^services\/[^/]+\/adapters\//.test(file);
const isPure = (file) =>
  /^services\/[^/]+\/(domain|application|ports)\//.test(file) ||
  /^layers\/data-access\/nodejs\/(ports|shared)\//.test(file);
const isException = (file, dep) =>
  ADAPTER_IMPORT_EXCEPTIONS.some(([f, d]) => f === file && d === dep);

/** Layer 어댑터면 포트 이름(모르면 '?'), 아니면 null. */
const portOf = (file) => {
  if (!file.startsWith(`${LAYER}/adapters/`)) return null;
  const port = path.basename(file, '.js').replace(ADAPTER_PREFIX, '');
  return KNOWN_PORTS.has(port) ? port : '?';
};

// ───────────── AST 읽기 ─────────────

const literalText = (node) =>
  node && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) ? node.text : null;

/** 멤버 접근의 대상 이름: a.b → 'a', x.a.b → 'a', a['b'] → 'a'. */
const objectName = (node) =>
  ts.isIdentifier(node) ? node.text : ts.isPropertyAccessExpression(node) ? node.name.text : null;

/** node가 상위 노드의 이름 자리(x.require의 require, { require: 1 }의 키 등)인가. */
const isNamePosition = (node) =>
  node.parent?.name === node && !ts.isShorthandPropertyAssignment(node.parent);

/**
 * 소스 하나를 읽는다.
 * specs: 정적 import 경로. dynamic: 동적 로드 종류. members: { object, member } 멤버 접근
 * (member가 null이면 계산된 접근 a[b]).
 */
function scanSource(src, fileName = 'source.js') {
  const sf = ts.createSourceFile(fileName, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const specs = [];
  const dynamic = [];
  const members = [];

  const visit = (node) => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) {
      specs.push(literalText(node.moduleSpecifier));
    } else if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const isRequire = ts.isIdentifier(callee) && callee.text === 'require';
      if (isRequire || callee.kind === ts.SyntaxKind.ImportKeyword) {
        const spec = node.arguments.length === 1 ? literalText(node.arguments[0]) : null;
        if (spec === null) dynamic.push(isRequire ? 'require(비문자열)' : 'import(비문자열)');
        else specs.push(spec);
        node.arguments.forEach(visit); // 호출 자리의 require 식별자는 참조로 세지 않는다.
        return;
      }
      if (ts.isIdentifier(callee) && ['eval', 'Function'].includes(callee.text))
        dynamic.push(callee.text);
    } else if (ts.isNewExpression(node) && ts.isIdentifier(node.expression)) {
      if (node.expression.text === 'Function') dynamic.push('Function');
    } else if (ts.isPropertyAccessExpression(node)) {
      const object = objectName(node.expression);
      if (object === 'module' && node.name.text === 'require') dynamic.push('module.require');
      members.push({ object, member: node.name.text });
    } else if (ts.isElementAccessExpression(node)) {
      const key = literalText(node.argumentExpression);
      if (['require', 'mainModule'].includes(key)) dynamic.push(key);
      members.push({ object: objectName(node.expression), member: null });
    } else if (
      ts.isVariableDeclaration(node) &&
      node.initializer &&
      ts.isObjectBindingPattern(node.name)
    ) {
      // const { save } = userCourseStore
      const object = objectName(node.initializer);
      for (const el of node.name.elements) {
        const key = el.propertyName ?? el.name;
        members.push({ object, member: ts.isIdentifier(key) ? key.text : null });
      }
    } else if (ts.isIdentifier(node)) {
      const { text, parent } = node;
      if (['createRequire', 'mainModule'].includes(text)) dynamic.push(text);
      else if (text === 'require' && !isNamePosition(node)) {
        const resolveCall = ts.isPropertyAccessExpression(parent) && parent.name.text === 'resolve';
        if (!resolveCall) dynamic.push('require 참조');
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return { specs, dynamic, members };
}

// ───────────── 해석과 도달 ─────────────

/** overlay({ 상대경로: 소스 })를 실제 파일 위에 얹어 읽는다. */
function makeContext(overlay = {}) {
  const exists = (file) =>
    file in overlay || fs.statSync(path.join(ROOT, file), { throwIfNoEntry: false })?.isFile();
  const read = (file) => overlay[file] ?? fs.readFileSync(path.join(ROOT, file), 'utf8');
  const cache = new Map();
  const scan = (file) => cache.get(file) ?? cache.set(file, scanSource(read(file), file)).get(file);

  /** spec → 'pkg:<이름>' 또는 저장소 상대 파일 경로 */
  const resolve = (from, spec) => {
    const [head, ...rest] = spec.split('/');
    let base;
    if (spec.startsWith('.')) base = rel(path.resolve(ROOT, path.dirname(from), spec));
    else if (ALIASES[head]) base = path.posix.join(ALIASES[head], ...rest);
    else return `pkg:${spec}`;
    return [base, `${base}.js`, `${base}/index.js`].find(exists) ?? `${base}.js`;
  };

  /**
   * file에서 import를 따라가며 패키지, 구체 어댑터, 조립 지점에 닿는 경로를 모은다.
   * 그 셋에서는 더 들어가지 않는다. via는 사이에 거친 로컬 파일 목록이다.
   */
  const reach = (file) => {
    const hits = [];
    const seen = new Set([file]);
    const queue = [[file, []]];
    while (queue.length) {
      const [from, via] = queue.shift();
      for (const spec of scan(from).specs) {
        const dep = resolve(from, spec);
        if (isException(from, dep)) continue;
        if (pkgOf(dep) || isAdapter(dep) || ASSEMBLY[dep]) hits.push({ dep, via });
        else if (!seen.has(dep) && exists(dep)) {
          seen.add(dep);
          queue.push([dep, [...via, dep]]);
        }
      }
    }
    return hits;
  };
  return { scan, resolve, reach };
}

// ───────────── 규칙 ─────────────

function checkFile(ctx, file) {
  const errors = [];
  const add = (msg) => errors.push(`${file}: ${msg}`);
  const assembly = ASSEMBLY[file];
  const { dynamic, members } = ctx.scan(file);
  dynamic.forEach((d) => add(`동적 로드 금지 (${d})`));

  // 어댑터는 직접 import만 본다: Layer 안끼리, 같은 서비스 안끼리.
  if (isAdapter(file)) {
    for (const { dep, via } of ctx.reach(file))
      if (!via.length && isAdapter(dep) && serviceOf(dep) !== serviceOf(file))
        add(`다른 위치의 어댑터 import: ${dep}`);
    return errors;
  }

  for (const { dep, via } of ctx.reach(file)) {
    const pkg = pkgOf(dep);
    const route = via.length ? ` (경유: ${via.join(' → ')})` : '';

    if (isPure(file)) {
      // 규칙 1
      if (pkg && FORBIDDEN_PACKAGE.test(pkg))
        add(`domain·application은 ${pkg}를 쓰지 않는다${route}`);
      else if (isAdapter(dep)) add(`순수 계층에서 구체 어댑터 import: ${dep}${route}`);
      else if (ASSEMBLY[dep]) add(`순수 계층에서 조립 지점 import: ${dep}${route}`);
    } else if (pkg) {
      // 규칙 2 (src/의 기존 서비스·유틸은 제외)
      if (!via.length && FORBIDDEN_PACKAGE.test(pkg) && !assembly && !file.startsWith('src/'))
        add(`${pkg}는 조립 지점이나 adapters/에서만 import한다`);
    } else if (via.length) {
      // 규칙 3: 재수출이나 중간 파일을 거친 조립
      const kind = isAdapter(dep) ? '구체 어댑터' : '조립 지점';
      add(`다른 파일을 거쳐 ${kind} import 금지: ${dep}${route}`);
    } else if (isAdapter(dep)) {
      // 규칙 3, 4
      const port = portOf(dep);
      if (!assembly) add(`조립 지점(핸들러) 밖에서 구체 어댑터 import: ${dep}`);
      else if (port === '?') add(`포트를 알 수 없는 어댑터: ${dep}`);
      else if (port && !assembly.ports.includes(port))
        add(`조립 가능 목록 밖 어댑터: ${path.basename(dep, '.js')} (${port})`);
      else if (!port && !(assembly.services ?? []).includes(serviceOf(dep)))
        add(`다른 서비스(${serviceOf(dep)})의 어댑터 import: ${dep}`);
    } else if (dep !== file) {
      // 다른 조립 지점을 가져오면 그 포트·서비스까지 이 조립 지점 목록 안이어야 한다.
      if (!assembly) {
        add(`조립 지점 밖에서 조립 지점 import: ${dep}`);
        continue;
      }
      const target = ASSEMBLY[dep];
      const extra = [
        ...target.ports.filter((p) => !assembly.ports.includes(p)),
        ...(target.services ?? []).filter((s) => !(assembly.services ?? []).includes(s)),
      ];
      if (extra.length) add(`${dep}를 거쳐 목록 밖 포트·서비스 조립: ${extra.join(', ')}`);
    }
  }

  // 규칙 5
  const limit = USER_COURSE_METHODS[serviceOf(file)];
  if (limit)
    for (const { object, member } of members) {
      if (!/usercourse/i.test(object ?? '') || limit.methods.includes(member)) continue;
      if (member === null) add(`${object}[...] 계산된 접근 금지`);
      else
        add(
          `${limit.name}는 UserCourseStore.${member}를 쓰지 않는다 (${limit.methods.join(', ')}만 허용)`,
        );
    }

  return errors;
}

function listFiles(dir) {
  const abs = path.join(ROOT, dir);
  if (!fs.existsSync(abs)) return [];
  return fs.readdirSync(abs, { withFileTypes: true }).flatMap((e) => {
    const child = `${dir}/${e.name}`;
    if (e.name === 'node_modules') return [];
    return e.isDirectory() ? listFiles(child) : /\.[cm]?js$/.test(e.name) ? [child] : [];
  });
}

const scopeFiles = () => SCOPE.flatMap(listFiles).sort();

/** files를 주지 않으면 overlay 파일만 검사한다. */
function check({ overlay = {}, files = Object.keys(overlay) } = {}) {
  const ctx = makeContext(overlay);
  return files.flatMap((file) => checkFile(ctx, file));
}

module.exports = {
  ROOT,
  ASSEMBLY,
  ADAPTER_IMPORT_EXCEPTIONS,
  USER_COURSE_METHODS,
  scanSource,
  check,
  scopeFiles,
  makeContext,
};
