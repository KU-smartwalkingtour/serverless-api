/**
 * #70 ② 최근 본 코스 GSI(usercourse_updated_at_index) 반영 시간 측정.
 *
 * 코스 상세(GET /courses/{id})를 로그인 상태로 부르면 RECENT 행이 갱신된다. 응답을 받은 시점부터
 * GET /user/courses/recent-courses의 첫 항목이 그 코스가 될 때까지 --interval 간격으로 다시 조회한다.
 * 목록은 updated_at 내림차순이므로 코스 두 개 이상을 번갈아 보면 매번 첫 항목이 바뀌어야 한다.
 *
 * 사용 예(개인 스테이지, 픽스처 코스 2개):
 *   node scripts/measure/gsi-lag.js --runs 30 --interval 100
 * 출력: 사람이 읽는 요약과 마지막 줄의 JSON(RESULT …). JSON만 보고하면 된다.
 */
const {
  targetFromEnv,
  summarize,
  countBy,
  sleep,
  timedRequest,
  login,
  readOptions,
} = require('./lib');

const DEFAULTS = {
  runs: 30,
  interval: 100,
  timeout: 10000,
  pause: 300,
  courses: 'seoultrail_dev_fixture_1,seoultrail_dev_fixture_2',
};

/** 한 번 측정: 조회 → 목록 첫 항목이 될 때까지 재조회. */
async function measureOnce({ api, token, courseId, interval, timeout }) {
  const view = await timedRequest(api, 'GET', `/courses/${encodeURIComponent(courseId)}`, {
    token,
  });
  if (view.status !== 200) return { courseId, error: `view HTTP ${view.status}` };
  const viewedAt = Date.now();
  let polls = 0;
  while (Date.now() - viewedAt <= timeout) {
    polls += 1;
    const list = await timedRequest(api, 'GET', '/user/courses/recent-courses', { token });
    if (list.status !== 200) return { courseId, error: `list HTTP ${list.status}` };
    if (Array.isArray(list.json) && list.json[0]?.course_id === courseId) {
      return { courseId, lagMs: Date.now() - viewedAt, polls, viewMs: view.ms };
    }
    await sleep(interval);
  }
  return { courseId, error: 'timeout', polls };
}

async function main() {
  const opts = readOptions(DEFAULTS);
  const { api, stage } = targetFromEnv();
  const courses = opts.courses
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (courses.length < 2) throw new Error('--courses에 코스 ID를 2개 이상 지정한다');

  const token = await login(api);
  const results = [];
  for (let i = 0; i < opts.runs; i += 1) {
    const r = await measureOnce({
      api,
      token,
      courseId: courses[i % courses.length],
      interval: opts.interval,
      timeout: opts.timeout,
    });
    results.push(r);
    console.log(
      `${String(i + 1).padStart(3)} ${r.courseId} ` +
        (r.error ? `ERROR ${r.error}` : `lag=${r.lagMs}ms polls=${r.polls}`),
    );
    await sleep(opts.pause);
  }

  const ok = results.filter((r) => !r.error);
  const summary = {
    measure: 'gsi-lag',
    stage,
    at: new Date().toISOString(),
    options: { runs: opts.runs, intervalMs: opts.interval, timeoutMs: opts.timeout },
    lagMs: summarize(ok.map((r) => r.lagMs)),
    firstPollHitRate: ok.length ? ok.filter((r) => r.polls === 1).length / ok.length : null,
    polls: countBy(ok.map((r) => String(r.polls))),
    viewMs: summarize(ok.map((r) => r.viewMs)),
    errors: countBy(results.filter((r) => r.error).map((r) => r.error)),
  };
  console.log(`RESULT ${JSON.stringify(summary)}`);
}

if (require.main === module) {
  main().catch((err) => {
    console.error(`측정 실패: ${err.message}`);
    process.exitCode = 1;
  });
}

module.exports = { measureOnce };
