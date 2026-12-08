#!/usr/bin/env node
/**
 * 배포 후 스모크 테스트 (#80)
 *
 * 배포 직후 실제 서버가 살아 있는지 Route별로 한 번씩 불러 본다. Node 20 내장 fetch만 쓴다.
 * 파일 이름이 *.test.js가 아니므로 jest는 이 파일을 테스트로 실행하지 않는다.
 * 이 스크립트 자체의 테스트는 smoke.test.js에 있고, fetch를 jest mock으로 바꿔 실제 서버를 부르지 않는다.
 *
 * ⚠ #54(stage별 테이블 이름 주입)가 병합되기 전에는 실제 서버에 실행하지 않는다.
 *   그 전에는 dev stage도 운영 테이블을 쓴다(AGENTS.md 2절).
 *
 * 실행:
 *   node tests/smoke/smoke.js <기준 URL>
 *   SMOKE_BASE_URL=<기준 URL> node tests/smoke/smoke.js
 *
 * 옵션:
 *   --timeout-ms <n>           일반 Route 시간 제한(기본 5000)
 *   --external-timeout-ms <n>  외부 API를 부르는 safety-info Route 시간 제한(기본 15000)
 *   --write                    쓰기 검사도 한다. --stage(production 아님), SMOKE_TOKEN, --course-id가 필요하다.
 *                              production으로 보이는 주소에서는 거부한다.
 *   --stage <이름>             대상 stage. --write일 때 필수
 *   --course-id <ID>           쓰기 검사(최근 본 코스 기록·삭제)에 쓸 코스 ID
 *
 * 환경 변수:
 *   SMOKE_BASE_URL  기준 URL(인자가 없을 때)
 *   SMOKE_TOKEN     스모크 전용 계정의 액세스 토큰. 있으면 인증 Route를 2xx로 확인한다.
 *                   없으면 인증 Route는 401(Route와 JWT Authorizer가 붙어 있음)만 확인한다.
 *                   토큰은 출력하지 않는다. 명령줄 인자로 받지 않는 것도 셸 기록에 남기지 않기 위해서다.
 *
 * 종료 코드: 0 모두 통과, 1 하나 이상 실패, 2 입력 오류 또는 쓰기 거부(요청을 보내지 않음)
 */

const DEFAULT_TIMEOUT_MS = 5000;
const DEFAULT_EXTERNAL_TIMEOUT_MS = 15000;

// 서울시청 근처. 외부 API가 받는 평범한 좌표면 된다.
const SAMPLE = { lat: '37.5665', lon: '126.978' };

/**
 * 읽기 검사 대상: 도메인별 GET 하나씩(sst.config.ts의 Route).
 * 인증 없이 부를 수 있는 GET은 /health, /api-docs, /api-docs/json뿐이라,
 * 도메인 Route는 SMOKE_TOKEN이 있으면 2xx, 없으면 401을 기대한다.
 */
const READ_CHECKS = [
  { domain: 'health', method: 'GET', path: '/health', auth: false },
  { domain: 'docs', method: 'GET', path: '/api-docs/json', auth: false },
  {
    domain: 'course-catalog',
    method: 'GET',
    path: `/courses/home?lat=${SAMPLE.lat}&lon=${SAMPLE.lon}&n=1`,
    auth: true,
  },
  { domain: 'user-activity', method: 'GET', path: '/user/stats', auth: true },
  { domain: 'identity', method: 'GET', path: '/user/profile', auth: true },
  {
    domain: 'safety-info',
    method: 'GET',
    path: `/weather?lat=${SAMPLE.lat}&lon=${SAMPLE.lon}`,
    auth: true,
    external: true,
  },
];

/** 쓰기 검사: 스모크 계정의 최근 본 코스를 기록하고 바로 지운다. */
const writeChecks = (courseId) => {
  const path = `/user/courses/recent-courses/${encodeURIComponent(courseId)}`;
  return [
    { domain: 'user-activity', method: 'PUT', path, auth: true, write: true },
    { domain: 'user-activity', method: 'DELETE', path, auth: true, write: true },
  ];
};

const PRODUCTION_HOSTS = ['ku-smartwalkingtour.site'];
const PRODUCTION_STAGES = ['production', 'prod'];

class UsageError extends Error {}

const isProductionLike = (url, stage) => {
  const host = url.hostname.toLowerCase();
  const productionHost = PRODUCTION_HOSTS.some(
    (domain) => host === domain || host.endsWith(`.${domain}`),
  );
  const productionStage = stage !== undefined && PRODUCTION_STAGES.includes(stage.toLowerCase());
  return productionHost || productionStage || /(^|[.-])prod(uction)?([.-]|$)/.test(host);
};

const parsePositiveInt = (name, value) => {
  const number = Number(value);
  if (!Number.isInteger(number) || number <= 0) {
    throw new UsageError(`${name}은 양의 정수여야 한다: ${value}`);
  }
  return number;
};

const parseArgs = (argv, env) => {
  const options = {
    baseUrl: undefined,
    write: false,
    stage: undefined,
    courseId: undefined,
    timeoutMs: DEFAULT_TIMEOUT_MS,
    externalTimeoutMs: DEFAULT_EXTERNAL_TIMEOUT_MS,
  };
  const rest = [...argv];
  while (rest.length > 0) {
    const arg = rest.shift();
    const valueOf = () => {
      if (rest.length === 0) throw new UsageError(`${arg} 뒤에 값이 필요하다`);
      return rest.shift();
    };
    if (arg === '--write') options.write = true;
    else if (arg === '--stage') options.stage = valueOf();
    else if (arg === '--course-id') options.courseId = valueOf();
    else if (arg === '--timeout-ms') options.timeoutMs = parsePositiveInt(arg, valueOf());
    else if (arg === '--external-timeout-ms')
      options.externalTimeoutMs = parsePositiveInt(arg, valueOf());
    else if (arg.startsWith('--')) throw new UsageError(`알 수 없는 옵션: ${arg}`);
    else if (options.baseUrl === undefined) options.baseUrl = arg;
    else throw new UsageError(`기준 URL은 하나만 받는다: ${arg}`);
  }

  const raw = options.baseUrl ?? env.SMOKE_BASE_URL;
  if (!raw) throw new UsageError('기준 URL이 없다. 인자 또는 SMOKE_BASE_URL로 넘긴다');
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new UsageError(`기준 URL 형식이 아니다: ${raw}`);
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new UsageError(`http(s) 주소만 받는다: ${raw}`);
  }
  options.baseUrl = url;
  options.token = env.SMOKE_TOKEN || undefined;

  if (options.write) {
    if (isProductionLike(url, options.stage)) {
      throw new UsageError(
        `production으로 보이는 주소·stage에서는 --write를 거부한다: ${url.host}`,
      );
    }
    if (!options.stage) {
      throw new UsageError(
        '--write에는 --stage가 필요하다(주소만으로 production 여부를 알 수 없음)',
      );
    }
    if (!options.token) throw new UsageError('--write에는 SMOKE_TOKEN이 필요하다');
    if (!options.courseId) throw new UsageError('--write에는 --course-id가 필요하다');
  }
  return options;
};

/** 기대 결과와 통과 판정 */
const expectationOf = (check, hasToken) => {
  if (check.auth && !hasToken) {
    return { label: '401', pass: (status) => status === 401 };
  }
  if (check.external) {
    // 외부 API가 느리거나 일부 실패해도 응답만 오면 통과(부분 응답, #64).
    // 503은 #64 설계에서 "출처 없음"을 알리는 정상 응답이다. 그 밖의 5xx는 함수 오류로 본다.
    return { label: '응답(<500, 503)', pass: (status) => status < 500 || status === 503 };
  }
  return { label: '2xx', pass: (status) => status >= 200 && status < 300 };
};

const joinUrl = (baseUrl, path) => {
  const base = baseUrl.href.replace(/\/+$/, '');
  return `${base}${path}`;
};

const runCheck = async (
  check,
  { baseUrl, token, timeoutMs, externalTimeoutMs, fetchImpl, now },
) => {
  const expectation = expectationOf(check, Boolean(token));
  const limit = check.external ? externalTimeoutMs : timeoutMs;
  const headers = { accept: 'application/json' };
  if (check.auth && token) headers.authorization = `Bearer ${token}`;

  // 시간 제한을 넘기면 요청을 abort한다. abort 때문에 fetch가 먼저 거부될 수 있으므로
  // 어느 쪽이 먼저 끝나든 timedOut 플래그로 "시간 초과"를 판정한다.
  const controller = new AbortController();
  let timedOut = false;
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      reject(new Error('timeout'));
      controller.abort();
    }, limit);
  });

  const started = now();
  const base = {
    domain: check.domain,
    route: `${check.method} ${check.path}`,
    expected: expectation.label,
  };
  try {
    const response = await Promise.race([
      fetchImpl(joinUrl(baseUrl, check.path), {
        method: check.method,
        headers,
        signal: controller.signal,
      }),
      timeout,
    ]);
    const ms = now() - started;
    const pass = expectation.pass(response.status);
    return {
      ...base,
      status: response.status,
      ms,
      pass,
      note: pass ? '' : '기대와 다른 상태 코드',
    };
  } catch (error) {
    const ms = now() - started;
    return {
      ...base,
      status: null,
      ms,
      pass: false,
      note: timedOut ? `시간 초과(${limit}ms)` : `요청 실패: ${error.message}`,
    };
  } finally {
    clearTimeout(timer);
  }
};

const formatTable = (results) => {
  const header = ['도메인', 'Route', '기대', '상태', '시간(ms)', '결과', '비고'];
  const rows = results.map((r) => [
    r.domain,
    r.route,
    r.expected,
    r.status === null ? '-' : String(r.status),
    String(Math.round(r.ms)),
    r.pass ? 'PASS' : 'FAIL',
    r.note,
  ]);
  return [header, header.map(() => '---'), ...rows]
    .map((cells) => `| ${cells.join(' | ')} |`)
    .join('\n');
};

/**
 * 검사를 순서대로 실행한다. 쓰기 검사(PUT 뒤 DELETE)는 순서가 중요하므로 병렬로 돌리지 않는다.
 * @returns {Promise<{ results: object[], failed: number }>}
 */
const runSmoke = async (options, { fetchImpl = globalThis.fetch, now = Date.now } = {}) => {
  const checks = options.write ? [...READ_CHECKS, ...writeChecks(options.courseId)] : READ_CHECKS;
  const results = [];
  for (const check of checks) {
    results.push(await runCheck(check, { ...options, fetchImpl, now }));
  }
  return { results, failed: results.filter((r) => !r.pass).length };
};

/**
 * @param {string[]} argv process.argv.slice(2)
 * @param {object} env process.env
 * @returns {Promise<number>} 종료 코드
 */
const main = async (argv, env, { log = console.log, error = console.error, ...deps } = {}) => {
  let options;
  try {
    options = parseArgs(argv, env);
  } catch (e) {
    if (e instanceof UsageError) {
      error(`smoke: ${e.message}`);
      return 2;
    }
    throw e;
  }

  log(
    `smoke: ${options.baseUrl.origin}${options.write ? ` (쓰기 포함, stage=${options.stage})` : ' (읽기만)'}`,
  );
  if (!options.token) log('smoke: SMOKE_TOKEN 없음 → 인증 Route는 401만 확인한다');

  const { results, failed } = await runSmoke(options, deps);
  log(formatTable(results));
  log(`smoke: ${results.length - failed}/${results.length} 통과`);
  return failed > 0 ? 1 : 0;
};

module.exports = {
  READ_CHECKS,
  writeChecks,
  isProductionLike,
  parseArgs,
  runSmoke,
  formatTable,
  main,
  UsageError,
};

if (require.main === module) {
  main(process.argv.slice(2), process.env).then(
    (code) => {
      process.exitCode = code;
    },
    (e) => {
      console.error(e);
      process.exitCode = 1;
    },
  );
}
