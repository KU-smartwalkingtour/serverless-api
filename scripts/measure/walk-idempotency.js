/**
 * #65 QR2.1 dev 실측: 같은 Idempotency-Key로 POST /user/stats/walk를 동시에 보내도 누적 거리가 한 번만 느는지.
 *
 * 한 회차: GET /user/stats(전) → 새 키 하나로 --concurrency개를 동시에 보냄 → 같은 키에 다른 거리 1회(409 기대)
 *          → GET /user/stats(후). 누적 증가가 --distance 한 번인지, 응답이 모두 같은지 본다.
 * 테스트(tests/quality/qr2-1-walk-idempotency.test.js)는 가짜 테이블이라 실제 DynamoDB의 조건부 트랜잭션 경합을
 * 재현하지 못한다. 이 스크립트가 그 부분을 실제 배포에서 확인한다.
 *
 * **쓰기 요청이다.** 측정 계정의 걷기 기록과 누적 거리가 회차마다 --distance만큼 는다(기본 0.01km).
 * production은 거부한다(lib.requireDevTarget). 공유 dev에서는 측정 전용 계정을 쓴다.
 *
 * 사용 예: node scripts/measure/walk-idempotency.js --rounds 5 --concurrency 10
 * 출력: 사람이 읽는 줄과 마지막 줄의 JSON(RESULT …). JSON만 보고하면 된다.
 */
const { randomUUID } = require('node:crypto');
const {
  targetFromEnv,
  summarize,
  countBy,
  sleep,
  timedRequest,
  login,
  readOptions,
} = require('./lib');

const DEFAULTS = { rounds: 5, concurrency: 10, distance: 0.01, pause: 500 };
const EPSILON = 1e-6;

const totalOf = async (api, token) => {
  const res = await timedRequest(api, 'GET', '/user/stats', { token });
  if (res.status !== 200) throw new Error(`GET /user/stats HTTP ${res.status}`);
  return Number(res.json?.total_walk_distance_km ?? 0);
};

const postWalk = (api, token, key, distanceKm) =>
  timedRequest(api, 'POST', '/user/stats/walk', {
    token,
    body: { distance_km: distanceKm },
    headers: { 'idempotency-key': key },
  });

/**
 * 한 회차. 응답 본문의 new_total은 비교에서 쓰지 않는다(다른 요청이 끼면 달라질 수 있다).
 * @returns {Promise<object>} 회차 결과
 */
async function measureRound({ api, token, concurrency, distance, key = randomUUID() }) {
  const before = await totalOf(api, token);
  const responses = await Promise.all(
    Array.from({ length: concurrency }, () => postWalk(api, token, key, distance)),
  );
  const conflict = await postWalk(api, token, key, distance * 2);
  const after = await totalOf(api, token);

  const delta = after - before;
  const increments = Math.round(delta / distance);
  const bodies = new Set(responses.map((r) => JSON.stringify(r.json)));
  return {
    statuses: responses.map((r) => r.status),
    sameBody: bodies.size === 1,
    conflictStatus: conflict.status,
    delta: Math.round(delta * 1e6) / 1e6,
    increments,
    exactOnce: Math.abs(delta - distance) < EPSILON,
    ms: responses.map((r) => r.ms),
  };
}

/** 회차 결과들을 RESULT JSON으로 요약한다. */
function summarizeRounds(stage, options, rounds) {
  return {
    measure: 'walk-idempotency',
    stage,
    at: new Date().toISOString(),
    options,
    rounds: rounds.length,
    exactOnceRounds: rounds.filter((r) => r.exactOnce).length,
    increments: countBy(rounds.map((r) => String(r.increments))),
    sameBodyRounds: rounds.filter((r) => r.sameBody).length,
    http: countBy(rounds.flatMap((r) => r.statuses.map(String))),
    conflictHttp: countBy(rounds.map((r) => String(r.conflictStatus))),
    ms: summarize(rounds.flatMap((r) => r.ms)),
  };
}

async function main() {
  const opts = readOptions(DEFAULTS);
  const { api, stage } = targetFromEnv();
  const token = await login(api);
  const rounds = [];
  for (let i = 0; i < opts.rounds; i += 1) {
    const r = await measureRound({
      api,
      token,
      concurrency: opts.concurrency,
      distance: opts.distance,
    });
    rounds.push(r);
    console.log(
      `${String(i + 1).padStart(3)} 증가 ${r.increments}회(delta=${r.delta}km) ` +
        `HTTP ${JSON.stringify(countBy(r.statuses.map(String)))} 같은 응답 ${r.sameBody} 충돌 ${r.conflictStatus}`,
    );
    await sleep(opts.pause);
  }
  const summary = summarizeRounds(stage, opts, rounds);
  console.log(`RESULT ${JSON.stringify(summary)}`);
}

if (require.main === module) {
  main().catch((err) => {
    console.error(`측정 실패: ${err.message}`);
    process.exitCode = 1;
  });
}

module.exports = { measureRound, summarizeRounds };
