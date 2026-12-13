/**
 * #70 dev 선행 검증용 측정 스크립트의 공통 부분.
 * AWS SDK를 쓰지 않고, 사람이 지정한 개발용 API를 HTTP로만 부른다. 토큰과 비밀번호는 출력하지 않는다.
 *
 * 환경 변수
 *   MEASURE_API       측정할 API 주소(SST 출력의 api 값). API Gateway 기본 주소(execute-api)만 받는다.
 *                     production은 사용자 지정 도메인(ku-smartwalkingtour.site)을 쓰므로 여기서 걸린다
 *   MEASURE_STAGE     그 API의 stage 이름. production은 거부한다
 *   MEASURE_EMAIL     해당 stage의 테스트 계정 이메일
 *   MEASURE_PASSWORD  해당 stage의 테스트 계정 비밀번호
 */
const { parseArgs } = require('node:util');
const { performance } = require('node:perf_hooks');

const PRODUCTION = /prod/i;
const PRODUCTION_HOST = 'ku-smartwalkingtour.site';
const EXECUTE_API_HOST = /^[a-z0-9]+\.execute-api\.[a-z0-9-]+\.amazonaws\.com$/;

/** production을 가리키는 설정이면 측정하지 않는다. */
function requireDevTarget({ api, stage }) {
  if (!stage || !stage.trim()) throw new Error('MEASURE_STAGE를 지정한다(production 금지)');
  if (PRODUCTION.test(stage)) throw new Error('production stage는 측정하지 않는다');
  let url;
  try {
    url = new URL(api);
  } catch {
    throw new Error('MEASURE_API에 https:// 로 시작하는 API 주소를 지정한다');
  }
  const host = url.hostname.toLowerCase();
  if (host === PRODUCTION_HOST || host.endsWith(`.${PRODUCTION_HOST}`) || PRODUCTION.test(host)) {
    throw new Error('production API 주소는 측정하지 않는다');
  }
  if (url.protocol !== 'https:' || !EXECUTE_API_HOST.test(host)) {
    throw new Error(
      'MEASURE_API는 API Gateway 기본 주소(https://….execute-api.….amazonaws.com)여야 한다',
    );
  }
  return { api: url.origin, stage: stage.trim() };
}

/** 정렬된 값에서 nearest-rank 백분위수. 값이 없으면 null. */
function percentile(sorted, p) {
  if (!sorted.length) return null;
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.min(sorted.length, Math.max(1, rank)) - 1];
}

/** 숫자 목록 요약(ms 단위, 소수 첫째 자리까지). */
function summarize(values) {
  const sorted = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  const round = (v) => (v === null ? null : Math.round(v * 10) / 10);
  return {
    n: sorted.length,
    min: round(sorted[0] ?? null),
    p50: round(percentile(sorted, 50)),
    p95: round(percentile(sorted, 95)),
    max: round(sorted.at(-1) ?? null),
  };
}

/** X-Source-Status 헤더("weather=ok, airQuality=stale")를 객체로 바꾼다. */
function parseSourceStatus(header) {
  const result = {};
  for (const part of String(header || '').split(',')) {
    const [name, status] = part.split('=').map((s) => s && s.trim());
    if (name && status) result[name] = status;
  }
  return result;
}

/** 값별 개수. 예: ['ok','ok','stale'] → { ok: 2, stale: 1 } */
function countBy(values) {
  return values.reduce((acc, v) => ({ ...acc, [v]: (acc[v] || 0) + 1 }), {});
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** fetch 한 번과 걸린 시간(ms). 본문은 JSON이면 해석한다. headers는 더 보낼 헤더다(#65: Idempotency-Key). */
async function timedRequest(api, method, path, { token, body, headers: extra = {} } = {}) {
  const headers = { accept: 'application/json', ...extra };
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const started = performance.now();
  const res = await fetch(api + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  const ms = performance.now() - started;
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: res.status, headers: res.headers, json, ms };
}

async function login(api) {
  const email = process.env.MEASURE_EMAIL;
  const password = process.env.MEASURE_PASSWORD;
  if (!email || !password) throw new Error('MEASURE_EMAIL과 MEASURE_PASSWORD를 지정한다');
  const res = await timedRequest(api, 'POST', '/auth/login', { body: { email, password } });
  if (res.status !== 200 || !res.json?.accessToken) {
    throw new Error(`로그인 실패: HTTP ${res.status}`);
  }
  return res.json.accessToken;
}

/** 공통 옵션 해석. defaults의 키가 옵션 이름이다(숫자는 숫자로 바꾼다). */
function readOptions(defaults, argv = process.argv.slice(2)) {
  const options = Object.fromEntries(
    Object.keys(defaults).map((name) => [name, { type: 'string' }]),
  );
  const { values } = parseArgs({ args: argv, options });
  const result = {};
  for (const [name, fallback] of Object.entries(defaults)) {
    const raw = values[name];
    if (raw === undefined) result[name] = fallback;
    else if (typeof fallback === 'number') {
      const n = Number(raw);
      if (!Number.isFinite(n) || n <= 0) throw new Error(`--${name}는 양수다`);
      result[name] = n;
    } else result[name] = raw;
  }
  return result;
}

function targetFromEnv(env = process.env) {
  return requireDevTarget({ api: env.MEASURE_API, stage: env.MEASURE_STAGE });
}

module.exports = {
  requireDevTarget,
  targetFromEnv,
  percentile,
  summarize,
  parseSourceStatus,
  countBy,
  sleep,
  timedRequest,
  login,
  readOptions,
};
