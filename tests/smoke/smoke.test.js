/**
 * #80: 배포 후 스모크 스크립트(smoke.js) 자체의 테스트.
 * global.fetch를 jest mock으로 바꿔 실제 서버를 부르지 않는다.
 */
const smoke = require('./smoke');

const DEV_URL = 'https://abc123.execute-api.ap-northeast-2.amazonaws.com';
const PROD_URL = 'https://api.ku-smartwalkingtour.site';
const TOKEN = 'test-token-not-real';

const response = (status) => ({ status, ok: status >= 200 && status < 300 });

// 경로별로 상태 코드를 정해 주는 fetch mock
const fetchByPath = (statusFor) =>
  jest.fn(async (url) => response(statusFor(new URL(url).pathname)));

// signal이 abort될 때까지 끝나지 않는 fetch
const hangingFetch = (signal) =>
  new Promise((_, reject) => {
    signal.addEventListener('abort', () =>
      reject(Object.assign(new Error('aborted'), { name: 'AbortError' })),
    );
  });

const run = async (argv, env = {}) => {
  const out = [];
  const err = [];
  const code = await smoke.main(argv, env, {
    log: (line) => out.push(line),
    error: (line) => err.push(line),
  });
  return { code, out: out.join('\n'), err: err.join('\n') };
};

describe('smoke.js', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
  });

  describe('성공', () => {
    test('토큰 없이: 공개 Route는 2xx, 인증 Route는 401이면 모두 통과하고 종료 코드 0', async () => {
      global.fetch = fetchByPath((path) =>
        ['/health', '/api-docs/json'].includes(path) ? 200 : 401,
      );

      const { code, out } = await run([DEV_URL]);

      expect(code).toBe(0);
      expect(global.fetch).toHaveBeenCalledTimes(smoke.READ_CHECKS.length);
      expect(out).toContain(`${smoke.READ_CHECKS.length}/${smoke.READ_CHECKS.length} 통과`);
      expect(out).not.toContain('FAIL');
    });

    test('기본은 읽기만: GET 외의 요청을 보내지 않는다', async () => {
      global.fetch = fetchByPath(() => 200);

      await run([DEV_URL], { SMOKE_TOKEN: TOKEN });

      const methods = global.fetch.mock.calls.map(([, init]) => init.method);
      expect(new Set(methods)).toEqual(new Set(['GET']));
    });

    test('SMOKE_TOKEN이 있으면 인증 Route에 Bearer 토큰을 붙이고 2xx를 기대하며, 토큰은 출력하지 않는다', async () => {
      global.fetch = fetchByPath(() => 200);

      const { code, out } = await run([], { SMOKE_BASE_URL: DEV_URL, SMOKE_TOKEN: TOKEN });

      expect(code).toBe(0);
      const authCalls = global.fetch.mock.calls.filter(([url]) => url.includes('/user/'));
      expect(authCalls.length).toBeGreaterThan(0);
      authCalls.forEach(([, init]) => expect(init.headers.authorization).toBe(`Bearer ${TOKEN}`));
      const publicCall = global.fetch.mock.calls.find(([url]) => url.endsWith('/health'));
      expect(publicCall[1].headers.authorization).toBeUndefined();
      expect(out).not.toContain(TOKEN);
    });

    test('Route별 상태 코드와 걸린 시간을 표로 출력한다', async () => {
      global.fetch = fetchByPath(() => 200);
      let clock = 0;
      const now = () => {
        clock += 25;
        return clock;
      };

      const { results } = await smoke.runSmoke(smoke.parseArgs([DEV_URL], { SMOKE_TOKEN: TOKEN }), {
        fetchImpl: global.fetch,
        now,
      });
      const table = smoke.formatTable(results);

      expect(table).toContain('| 도메인 | Route | 기대 | 상태 | 시간(ms) | 결과 | 비고 |');
      expect(table).toContain('| health | GET /health | 2xx | 200 | 25 | PASS |  |');
      expect(results.map((r) => r.domain)).toEqual([
        'health',
        'docs',
        'course-catalog',
        'user-activity',
        'identity',
        'safety-info',
      ]);
    });

    test('safety-info는 외부 API가 일부 실패해도 응답만 오면 통과한다(503 포함, #64)', async () => {
      global.fetch = fetchByPath((path) => (path === '/weather' ? 503 : 200));

      const { code, out } = await run([DEV_URL], { SMOKE_TOKEN: TOKEN });

      expect(code).toBe(0);
      expect(out).toMatch(
        /\| safety-info \| GET \/weather\?[^|]*\| 응답\(<500, 503\) \| 503 \| \d+ \| PASS \|/,
      );
    });
  });

  describe('실패', () => {
    test('하나라도 기대와 다른 상태 코드면 FAIL로 표시하고 종료 코드 1', async () => {
      global.fetch = fetchByPath((path) => (path === '/user/stats' ? 500 : 200));

      const { code, out } = await run([DEV_URL], { SMOKE_TOKEN: TOKEN });

      expect(code).toBe(1);
      expect(out).toMatch(/\| user-activity \| GET \/user\/stats \| 2xx \| 500 \| \d+ \| FAIL \|/);
      expect(out).toContain(`${smoke.READ_CHECKS.length - 1}/${smoke.READ_CHECKS.length} 통과`);
    });

    test('토큰 없이 인증 Route가 401이 아니면(예: Authorizer가 빠져 200) 실패한다', async () => {
      global.fetch = fetchByPath(() => 200);

      const { code } = await run([DEV_URL]);

      expect(code).toBe(1);
    });

    test('safety-info도 500이면 실패한다(함수 오류)', async () => {
      global.fetch = fetchByPath((path) => (path === '/weather' ? 500 : 200));

      const { code } = await run([DEV_URL], { SMOKE_TOKEN: TOKEN });

      expect(code).toBe(1);
    });

    test('네트워크 오류는 상태 "-"와 함께 실패로 표시하고 나머지 Route는 계속 확인한다', async () => {
      global.fetch = jest.fn(async (url) => {
        if (url.endsWith('/health')) throw new TypeError('fetch failed');
        return response(200);
      });

      const { code, out } = await run([DEV_URL], { SMOKE_TOKEN: TOKEN });

      expect(code).toBe(1);
      expect(global.fetch).toHaveBeenCalledTimes(smoke.READ_CHECKS.length);
      expect(out).toMatch(
        /\| health \| GET \/health \| 2xx \| - \| \d+ \| FAIL \| 요청 실패: fetch failed \|/,
      );
    });
  });

  describe('시간 초과', () => {
    test('시간 제한을 넘긴 Route는 요청을 abort하고 실패로 표시한다', async () => {
      const signals = [];
      global.fetch = jest.fn((url, init) => {
        if (url.endsWith('/health')) {
          signals.push(init.signal);
          return hangingFetch(init.signal);
        }
        return Promise.resolve(response(200));
      });

      const { code, out } = await run([DEV_URL, '--timeout-ms', '20'], { SMOKE_TOKEN: TOKEN });

      expect(code).toBe(1);
      expect(signals[0].aborted).toBe(true);
      expect(out).toMatch(
        /\| health \| GET \/health \| 2xx \| - \| \d+ \| FAIL \| 시간 초과\(20ms\) \|/,
      );
    });

    test('safety-info는 외부 API용 시간 제한을 따로 쓴다: 일반 제한을 넘겨도 외부 제한 안에 오면 통과한다', async () => {
      global.fetch = jest.fn(async (url) => {
        if (new URL(url).pathname === '/weather') {
          await new Promise((resolve) => setTimeout(resolve, 40));
        }
        return response(200);
      });

      const { code } = await run([DEV_URL, '--timeout-ms', '10', '--external-timeout-ms', '1000'], {
        SMOKE_TOKEN: TOKEN,
      });

      expect(code).toBe(0);
    });

    test('safety-info도 외부 API용 시간 제한을 넘기면 실패한다', async () => {
      global.fetch = jest.fn((url, init) =>
        new URL(url).pathname === '/weather'
          ? hangingFetch(init.signal)
          : Promise.resolve(response(200)),
      );

      const { code, out } = await run(
        [DEV_URL, '--timeout-ms', '1000', '--external-timeout-ms', '20'],
        { SMOKE_TOKEN: TOKEN },
      );

      expect(code).toBe(1);
      expect(out).toContain('시간 초과(20ms)');
    });
  });

  describe('쓰기 거부', () => {
    test.each([
      ['커스텀 도메인', [PROD_URL]],
      ['커스텀 도메인 하위 경로', ['https://api.ku-smartwalkingtour.site/v1']],
      ['다른 하위 도메인', ['https://www.ku-smartwalkingtour.site']],
      ['--stage production', [DEV_URL, '--stage', 'production']],
      ['이름에 prod가 든 주소', ['https://prod.example.com']],
    ])(
      'production으로 보이는 주소(%s)에서는 --write를 거부하고 요청을 하나도 보내지 않는다',
      async (_label, args) => {
        global.fetch = jest.fn(async () => response(200));

        const { code, err } = await run(
          [
            ...args,
            '--write',
            '--stage',
            args.includes('--stage') ? 'production' : 'dev',
            '--course-id',
            'c1',
          ],
          { SMOKE_TOKEN: TOKEN },
        );

        expect(code).toBe(2);
        expect(err).toContain('--write를 거부한다');
        expect(global.fetch).not.toHaveBeenCalled();
      },
    );

    test('--stage 없이 --write를 주면 production 여부를 알 수 없으므로 거부한다', async () => {
      global.fetch = jest.fn(async () => response(200));

      const { code, err } = await run([DEV_URL, '--write', '--course-id', 'c1'], {
        SMOKE_TOKEN: TOKEN,
      });

      expect(code).toBe(2);
      expect(err).toContain('--stage');
      expect(global.fetch).not.toHaveBeenCalled();
    });

    test('토큰이나 코스 ID 없이 --write를 주면 거부한다', async () => {
      global.fetch = jest.fn(async () => response(200));

      const noToken = await run([DEV_URL, '--write', '--stage', 'dev', '--course-id', 'c1']);
      const noCourse = await run([DEV_URL, '--write', '--stage', 'dev'], { SMOKE_TOKEN: TOKEN });

      expect(noToken.code).toBe(2);
      expect(noCourse.code).toBe(2);
      expect(global.fetch).not.toHaveBeenCalled();
    });

    test('production이 아닌 dev 주소에서는 --write로 읽기 뒤에 최근 본 코스 기록(PUT)과 삭제(DELETE)를 순서대로 한다', async () => {
      global.fetch = fetchByPath(() => 200);

      const { code } = await run([DEV_URL, '--write', '--stage', 'dev', '--course-id', 'c1'], {
        SMOKE_TOKEN: TOKEN,
      });

      expect(code).toBe(0);
      const calls = global.fetch.mock.calls.map(
        ([url, init]) => `${init.method} ${new URL(url).pathname}`,
      );
      expect(calls.slice(-2)).toEqual([
        'PUT /user/courses/recent-courses/c1',
        'DELETE /user/courses/recent-courses/c1',
      ]);
    });
  });

  describe('입력 오류', () => {
    test.each([
      ['기준 URL 없음', [], {}],
      ['URL 형식 아님', ['not a url'], {}],
      ['http(s)가 아님', ['ftp://example.com'], {}],
      ['알 수 없는 옵션', [DEV_URL, '--unknown'], {}],
      ['시간 제한이 숫자가 아님', [DEV_URL, '--timeout-ms', 'abc'], {}],
    ])('%s이면 종료 코드 2이고 요청을 보내지 않는다', async (_label, argv, env) => {
      global.fetch = jest.fn(async () => response(200));

      const { code } = await run(argv, env);

      expect(code).toBe(2);
      expect(global.fetch).not.toHaveBeenCalled();
    });
  });
});
