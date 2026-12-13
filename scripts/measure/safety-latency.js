/**
 * #70 ③ P4 수치 근거: 외부 정보 경로의 응답 시간과 출처 상태 분포.
 *
 * 캐시를 비켜 가려고 요청마다 다른 위치(날씨·대기질은 약 10km 이상 떨어진 좌표, 의료시설은 서울 구)를 쓴다.
 * 이어서 첫 위치를 --repeat번 다시 불러 캐시 적중 시간을 잰다.
 * Lambda가 AWS에서 실제로 도는 배포(공유 dev)에서 잰다. `sst dev`는 함수가 내 PC에서 돌아 수치가 다르다.
 *
 * 사용 예: node scripts/measure/safety-latency.js --samples 20 --repeat 5
 * 출력: 사람이 읽는 줄과 마지막 줄의 JSON(RESULT …). JSON만 보고하면 된다.
 */
const {
  targetFromEnv,
  summarize,
  countBy,
  parseSourceStatus,
  sleep,
  timedRequest,
  login,
  readOptions,
} = require('./lib');

const DEFAULTS = { samples: 20, repeat: 5, pause: 500, routes: 'weather,airquality,medical' };

const SEOUL_GU = [
  '종로구',
  '중구',
  '용산구',
  '성동구',
  '광진구',
  '동대문구',
  '중랑구',
  '성북구',
  '강북구',
  '도봉구',
  '노원구',
  '은평구',
  '서대문구',
  '마포구',
  '양천구',
  '강서구',
  '구로구',
  '금천구',
  '영등포구',
  '동작구',
  '관악구',
  '서초구',
  '강남구',
  '송파구',
  '강동구',
];

/**
 * 내륙 위주 상자 안에서 서로 0.1도(약 10km) 이상 떨어진 좌표 n개. seed가 같으면 같은 좌표다.
 * 날씨 격자(5km)와 대기질 격자가 겹치지 않게 하려는 것이다.
 */
function spreadPoints(n, seed = Date.now()) {
  let state = seed % 2147483647 || 1;
  const rand = () => {
    state = (state * 48271) % 2147483647;
    return state / 2147483647;
  };
  const points = [];
  for (let tries = 0; points.length < n && tries < n * 200; tries += 1) {
    const lat = 35.2 + rand() * 2.5;
    const lon = 126.9 + rand() * 2.0;
    if (points.every((p) => Math.hypot(p.lat - lat, p.lon - lon) >= 0.1)) {
      points.push({ lat: lat.toFixed(4), lon: lon.toFixed(4) });
    }
  }
  return points;
}

const ROUTES = {
  weather: {
    path: '/weather',
    queries: (n, seed) => spreadPoints(n, seed),
  },
  airquality: {
    path: '/weather/airquality',
    queries: (n, seed) => spreadPoints(n, seed + 1),
  },
  medical: {
    path: '/medical/search',
    queries: (n) => SEOUL_GU.slice(0, n).map((gu) => ({ Q0: '서울특별시', Q1: gu })),
  },
};

const toPath = (path, query) => `${path}?${new URLSearchParams(query).toString()}`;

async function call(api, token, path, query) {
  const res = await timedRequest(api, 'GET', toPath(path, query), { token });
  return {
    status: res.status,
    ms: res.ms,
    sources: parseSourceStatus(res.headers.get('x-source-status')),
  };
}

/** 응답 목록 → 요약(HTTP 상태별 개수, 출처별 상태 개수, 시간 분포). */
function summarizeCalls(calls) {
  const bySource = {};
  for (const c of calls) {
    for (const [name, status] of Object.entries(c.sources)) {
      (bySource[name] ||= []).push(status);
    }
  }
  return {
    ms: summarize(calls.map((c) => c.ms)),
    http: countBy(calls.map((c) => String(c.status))),
    sources: Object.fromEntries(Object.entries(bySource).map(([k, v]) => [k, countBy(v)])),
    over3s: calls.filter((c) => c.ms > 3000).length,
  };
}

async function main() {
  const opts = readOptions(DEFAULTS);
  const { api, stage } = targetFromEnv();
  const names = opts.routes
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  for (const name of names) if (!ROUTES[name]) throw new Error(`알 수 없는 경로: ${name}`);

  const token = await login(api);
  const seed = Date.now();
  const result = { measure: 'safety-latency', stage, at: new Date().toISOString(), routes: {} };

  for (const name of names) {
    const { path, queries } = ROUTES[name];
    const list = queries(opts.samples, seed);
    const cold = [];
    for (const query of list) {
      const c = await call(api, token, path, query);
      cold.push(c);
      console.log(`${name} cold ${c.status} ${Math.round(c.ms)}ms ${JSON.stringify(c.sources)}`);
      await sleep(opts.pause);
    }
    const warm = [];
    for (let i = 0; i < opts.repeat; i += 1) {
      const c = await call(api, token, path, list[0]);
      warm.push(c);
      console.log(`${name} warm ${c.status} ${Math.round(c.ms)}ms ${JSON.stringify(c.sources)}`);
      await sleep(opts.pause);
    }
    result.routes[name] = { cold: summarizeCalls(cold), warm: summarizeCalls(warm) };
  }
  console.log(`RESULT ${JSON.stringify(result)}`);
}

if (require.main === module) {
  main().catch((err) => {
    console.error(`측정 실패: ${err.message}`);
    process.exitCode = 1;
  });
}

module.exports = { spreadPoints, summarizeCalls, SEOUL_GU };
