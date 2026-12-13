/**
 * #70: dev 선행 검증용 측정 스크립트(scripts/measure) 자체의 테스트.
 * global.fetch를 jest mock으로 바꿔 실제 서버를 부르지 않는다.
 */
const {
  requireDevTarget,
  percentile,
  summarize,
  parseSourceStatus,
  countBy,
  readOptions,
  login,
} = require('../../scripts/measure/lib');
const { measureOnce } = require('../../scripts/measure/gsi-lag');
const { spreadPoints, summarizeCalls, SEOUL_GU } = require('../../scripts/measure/safety-latency');

const DEV_API = 'https://abc123.execute-api.ap-northeast-2.amazonaws.com';

const jsonResponse = (status, body, headers = {}) => ({
  status,
  headers: new Headers(headers),
  text: async () => (body === undefined ? '' : JSON.stringify(body)),
});

afterEach(() => {
  delete global.fetch;
  delete process.env.MEASURE_EMAIL;
  delete process.env.MEASURE_PASSWORD;
});

describe('측정 대상 검사: production은 거부한다', () => {
  test('API Gateway 기본 주소와 개발 stage는 받고, 끝의 / 는 뗀다', () => {
    expect(requireDevTarget({ api: `${DEV_API}/`, stage: ' dev-me ' })).toEqual({
      api: DEV_API,
      stage: 'dev-me',
    });
  });

  test.each([
    ['production stage', DEV_API, 'production'],
    ['prod stage', DEV_API, 'Prod'],
    ['stage 없음', DEV_API, ''],
    ['운영 도메인', 'https://api.ku-smartwalkingtour.site', 'dev-me'],
    ['운영 도메인 자체', 'https://ku-smartwalkingtour.site', 'dev-me'],
    ['http', 'http://abc123.execute-api.ap-northeast-2.amazonaws.com', 'dev-me'],
    ['다른 호스트', 'https://example.com', 'dev-me'],
    ['주소 아님', 'not-a-url', 'dev-me'],
    ['주소 없음', undefined, 'dev-me'],
  ])('%s', (_case, api, stage) => {
    expect(() => requireDevTarget({ api, stage })).toThrow();
  });
});

describe('통계', () => {
  test('nearest-rank 백분위수', () => {
    const sorted = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100];
    expect(percentile(sorted, 50)).toBe(50);
    expect(percentile(sorted, 95)).toBe(100);
    expect(percentile([7], 95)).toBe(7);
    expect(percentile([], 50)).toBeNull();
  });

  test('요약은 정렬하고 숫자가 아닌 값은 뺀다', () => {
    expect(summarize([30.04, 10, undefined, 20, NaN])).toEqual({
      n: 3,
      min: 10,
      p50: 20,
      p95: 30,
      max: 30,
    });
    expect(summarize([])).toEqual({ n: 0, min: null, p50: null, p95: null, max: null });
  });

  test('X-Source-Status 헤더 해석과 개수 세기', () => {
    expect(parseSourceStatus('weather=ok, airQuality=stale')).toEqual({
      weather: 'ok',
      airQuality: 'stale',
    });
    expect(parseSourceStatus(null)).toEqual({});
    expect(countBy(['ok', 'ok', 'stale'])).toEqual({ ok: 2, stale: 1 });
  });

  test('옵션: 숫자 기본값은 숫자로 바꾸고 0 이하는 거부한다', () => {
    const defaults = { runs: 30, courses: 'a,b' };
    expect(readOptions(defaults, ['--runs', '5'])).toEqual({ runs: 5, courses: 'a,b' });
    expect(() => readOptions(defaults, ['--runs', '0'])).toThrow('--runs');
    expect(() => readOptions(defaults, ['--unknown', '1'])).toThrow();
  });
});

describe('로그인: 토큰을 출력하지 않고 실패는 상태 코드만 알린다', () => {
  test('계정 정보가 없으면 요청하지 않는다', async () => {
    global.fetch = jest.fn();
    await expect(login(DEV_API)).rejects.toThrow('MEASURE_EMAIL');
    expect(global.fetch).not.toHaveBeenCalled();
  });

  test('성공하면 access token을 돌려주고, 실패는 HTTP 상태만 담는다', async () => {
    process.env.MEASURE_EMAIL = 'tester@example.com';
    process.env.MEASURE_PASSWORD = 'secret-pass-1';
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(jsonResponse(200, { accessToken: 'access-x' }))
      .mockResolvedValueOnce(jsonResponse(401, { error: 'no' }));
    await expect(login(DEV_API)).resolves.toBe('access-x');
    const [url, init] = global.fetch.mock.calls[0];
    expect(url).toBe(`${DEV_API}/auth/login`);
    expect(JSON.parse(init.body)).toEqual({
      email: 'tester@example.com',
      password: 'secret-pass-1',
    });
    const failure = await login(DEV_API).catch((err) => err);
    expect(failure.message).toBe('로그인 실패: HTTP 401');
  });
});

describe('GSI 반영 시간 1회 측정', () => {
  const recent = (ids) =>
    jsonResponse(
      200,
      ids.map((id) => ({ course_id: id })),
    );
  const opts = { api: DEV_API, token: 't', courseId: 'c1', interval: 1, timeout: 2000 };

  test('목록 첫 항목이 그 코스가 될 때까지 다시 조회하고 횟수를 센다', async () => {
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(jsonResponse(200, { course_id: 'c1' }))
      .mockResolvedValueOnce(recent(['c2', 'c1']))
      .mockResolvedValueOnce(recent(['c2', 'c1']))
      .mockResolvedValueOnce(recent(['c1', 'c2']));
    const r = await measureOnce(opts);
    expect(r).toMatchObject({ courseId: 'c1', polls: 3 });
    expect(r.lagMs).toBeGreaterThanOrEqual(0);
    expect(global.fetch.mock.calls.map(([url]) => new URL(url).pathname)).toEqual([
      '/courses/c1',
      '/user/courses/recent-courses',
      '/user/courses/recent-courses',
      '/user/courses/recent-courses',
    ]);
    expect(global.fetch.mock.calls[0][1].headers.authorization).toBe('Bearer t');
  });

  test('조회 실패, 목록 실패, 제한 시간 초과는 오류로 기록한다', async () => {
    global.fetch = jest.fn().mockResolvedValueOnce(jsonResponse(404, {}));
    await expect(measureOnce(opts)).resolves.toEqual({ courseId: 'c1', error: 'view HTTP 404' });

    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(jsonResponse(200, {}))
      .mockResolvedValueOnce(jsonResponse(500, {}));
    await expect(measureOnce(opts)).resolves.toEqual({ courseId: 'c1', error: 'list HTTP 500' });

    global.fetch = jest.fn(async (url) =>
      url.endsWith('/courses/c1') ? jsonResponse(200, {}) : recent(['c2']),
    );
    const r = await measureOnce({ ...opts, timeout: 20 });
    expect(r).toMatchObject({ courseId: 'c1', error: 'timeout' });
    expect(r.polls).toBeGreaterThan(0);
  });
});

describe('외부 정보 응답 시간 측정', () => {
  test('좌표는 같은 seed면 같고, 서로 0.1도 이상 떨어져 있으며 상자 안에 있다', () => {
    const points = spreadPoints(20, 42);
    expect(points).toHaveLength(20);
    expect(spreadPoints(20, 42)).toEqual(points);
    for (const [i, a] of points.entries()) {
      expect(Number(a.lat)).toBeGreaterThanOrEqual(35.2);
      expect(Number(a.lat)).toBeLessThanOrEqual(37.7);
      expect(Number(a.lon)).toBeGreaterThanOrEqual(126.9);
      expect(Number(a.lon)).toBeLessThanOrEqual(128.9);
      for (const b of points.slice(i + 1)) {
        expect(Math.hypot(a.lat - b.lat, a.lon - b.lon)).toBeGreaterThanOrEqual(0.0999);
      }
    }
  });

  test('의료시설은 서울 25개 구를 하나씩 쓴다', () => {
    expect(new Set(SEOUL_GU).size).toBe(25);
  });

  test('응답 요약: 시간 분포, HTTP 상태, 출처 상태, 3초 초과 개수', () => {
    const calls = [
      { status: 200, ms: 400, sources: { weather: 'ok', airQuality: 'ok' } },
      { status: 200, ms: 3100, sources: { weather: 'ok', airQuality: 'unavailable' } },
      { status: 503, ms: 3005, sources: {} },
    ];
    expect(summarizeCalls(calls)).toEqual({
      ms: { n: 3, min: 400, p50: 3005, p95: 3100, max: 3100 },
      http: { 200: 2, 503: 1 },
      sources: { weather: { ok: 2 }, airQuality: { ok: 1, unavailable: 1 } },
      over3s: 2,
    });
  });
});

describe('QR2.1 dev 실측: 같은 키 동시 요청 (#65)', () => {
  const { measureRound, summarizeRounds } = require('../../scripts/measure/walk-idempotency');

  /** 걷기 API 흉내. idempotent=false면 같은 키도 매번 더한다(결함 있는 서버). */
  const fakeWalkServer = ({ idempotent }) => {
    let total = 1;
    const seen = new Map();
    const requests = [];
    global.fetch = jest.fn(async (url, { method, headers, body }) => {
      requests.push({ method, path: new URL(url).pathname, headers });
      if (method === 'GET') return jsonResponse(200, { total_walk_distance_km: total });
      const key = headers['idempotency-key'];
      const { distance_km } = JSON.parse(body);
      if (idempotent && seen.has(key)) {
        if (seen.get(key).distance !== distance_km) return jsonResponse(409, { error: {} });
        return jsonResponse(200, seen.get(key).response);
      }
      total += distance_km;
      const response = { message: '걷기 거리가 성공적으로 기록되었습니다.', new_total: total };
      seen.set(key, { distance: distance_km, response });
      return jsonResponse(200, response);
    });
    return requests;
  };
  const round = () =>
    measureRound({ api: DEV_API, token: 't', concurrency: 10, distance: 0.01, key: 'k-1' });

  test('멱등한 서버: 증가 1회, 10개 응답 같음, 다른 거리는 409', async () => {
    const requests = fakeWalkServer({ idempotent: true });
    const r = await round();
    expect(r).toMatchObject({
      statuses: Array(10).fill(200),
      sameBody: true,
      conflictStatus: 409,
      increments: 1,
      exactOnce: true,
    });
    const posts = requests.filter((q) => q.method === 'POST');
    expect(posts).toHaveLength(11);
    for (const q of posts) expect(q.headers).toMatchObject({ 'idempotency-key': 'k-1' });
    expect(posts[0].headers.authorization).toBe('Bearer t');
  });

  test('결함 있는 서버는 잡아낸다: 동시 10회와 다른 거리 1회(2배)가 모두 더해져 12배', async () => {
    fakeWalkServer({ idempotent: false });
    const r = await round();
    expect(r).toMatchObject({ increments: 12, exactOnce: false, sameBody: false });
  });

  test('회차 요약', () => {
    const rounds = [
      {
        statuses: [200, 200],
        sameBody: true,
        conflictStatus: 409,
        increments: 1,
        exactOnce: true,
        ms: [100, 300],
      },
      {
        statuses: [200, 500],
        sameBody: false,
        conflictStatus: 409,
        increments: 2,
        exactOnce: false,
        ms: [200],
      },
    ];
    expect(summarizeRounds('dev-me', { rounds: 2 }, rounds)).toMatchObject({
      measure: 'walk-idempotency',
      stage: 'dev-me',
      rounds: 2,
      exactOnceRounds: 1,
      increments: { 1: 1, 2: 1 },
      sameBodyRounds: 1,
      http: { 200: 3, 500: 1 },
      conflictHttp: { 409: 2 },
      ms: { n: 3, min: 100, p50: 200, p95: 300, max: 300 },
    });
  });
});
