/**
 * #113: /api-docs, /api-docs/json의 OpenAPI servers는 요청이 들어온 API 도메인이다.
 * 전에는 production API Gateway 주소로 고정돼 dev·개인 스테이지의 "Try it out"이 production으로 요청했다.
 * AWS·배포 없이 핸들러를 직접 부른다.
 */
const fs = require('fs');
const path = require('path');
const { buildEvent } = require('../helpers/api-harness');
const docsUi = require('../../src/functions/docs');
const docsJson = require('../../src/functions/docs/json');
const { requestHostOf, withRequestServers } = require('../../src/utils/openapi-servers');

const STAGE_DOMAIN = 'abc123xyz9.execute-api.ap-northeast-2.amazonaws.com';

/** Swagger UI HTML에 들어간 명세. SwaggerUIBundle({ spec: <JSON>, ... })에서 꺼낸다. */
const specInHtml = (html) => JSON.parse(html.match(/spec: (\{.*\}),\n\s+dom_id/s)[1]);

const eventFor = (routeKey, { domainName, headers } = {}) => {
  const event = buildEvent(routeKey, { userId: null, headers });
  if (domainName === undefined) delete event.requestContext.domainName;
  else event.requestContext.domainName = domainName;
  return event;
};

const handlers = [
  ['GET /api-docs', docsUi.handler, (res) => specInHtml(res.body)],
  ['GET /api-docs/json', docsJson.handler, (res) => JSON.parse(res.body)],
];

describe.each(handlers)('%s', (routeKey, handler, specOf) => {
  test('servers는 요청이 들어온 API 도메인 하나다', async () => {
    const res = await handler(eventFor(routeKey, { domainName: STAGE_DOMAIN }));
    expect(res.statusCode).toBe(200);
    expect(specOf(res).servers).toEqual([
      { url: `https://${STAGE_DOMAIN}`, description: '이 API' },
    ]);
  });

  test('스테이지마다 다른 도메인을 그대로 따라간다(커스텀 도메인 포함)', async () => {
    for (const domainName of ['dev-api.example.test', 'API.Example.Test:8443']) {
      const res = await handler(eventFor(routeKey, { domainName }));
      expect(specOf(res).servers[0].url).toBe(`https://${domainName.toLowerCase()}`);
    }
  });

  test('domainName이 없으면 Host 헤더를 쓴다(대소문자 무시)', async () => {
    const event = eventFor(routeKey, { domainName: undefined, headers: {} });
    delete event.headers.host;
    event.headers.Host = 'local-stage.example.test';
    const res = await handler(event);
    expect(specOf(res).servers[0].url).toBe('https://local-stage.example.test');
  });

  test.each([
    ['도메인·Host 모두 없음', undefined],
    ['스크립트 주입 시도', 'evil.example.test</script><script>alert(1)</script>'],
    ['경로 포함', 'example.test/path'],
    ['스킴 포함', 'https://example.test'],
    ['공백 포함', 'example .test'],
  ])(
    '%s: servers 없이 명세를 주고 production 주소로 되돌아가지 않는다',
    async (_case, domainName) => {
      const event = eventFor(routeKey, { domainName });
      delete event.headers.host;
      const res = await handler(event);
      expect(res.statusCode).toBe(200);
      expect(specOf(res)).not.toHaveProperty('servers');
      expect(res.body).not.toContain('execute-api');
      expect(res.body).not.toContain('</script><script>');
    },
  );

  test('명세 본문(paths)은 그대로다', async () => {
    const res = await handler(eventFor(routeKey, { domainName: STAGE_DOMAIN }));
    expect(Object.keys(specOf(res).paths).length).toBeGreaterThan(20);
  });
});

describe('withRequestServers', () => {
  test('원본 명세를 바꾸지 않고 기존 servers를 대체한다', () => {
    const spec = Object.freeze({ openapi: '3.0.0', servers: [{ url: 'https://old.test' }] });
    expect(withRequestServers(spec, { requestContext: { domainName: 'new.test' } })).toEqual({
      openapi: '3.0.0',
      servers: [{ url: 'https://new.test', description: '이 API' }],
    });
    expect(withRequestServers(spec, {})).toEqual({ openapi: '3.0.0' });
    expect(spec.servers).toEqual([{ url: 'https://old.test' }]);
  });

  test.each([
    ['a.b', 'a.b'],
    ['localhost:3000', 'localhost:3000'],
    ['-bad.test', null],
    ['a'.repeat(64) + '.test', null],
    ['', null],
    [42, null],
  ])('requestHostOf(%j) → %j', (domainName, expected) => {
    expect(requestHostOf({ requestContext: { domainName } })).toBe(expected);
  });
});

test('src/ 아래에 하드코딩된 execute-api 주소가 없다', () => {
  const root = path.resolve(__dirname, '../../src');
  const files = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(js|ts|json)$/.test(entry.name)) files.push(full);
    }
  };
  walk(root);
  const offenders = files.filter((file) =>
    /https?:\/\/[a-z0-9]+\.execute-api\./i.test(fs.readFileSync(file, 'utf8')),
  );
  expect(offenders.map((file) => path.relative(root, file))).toEqual([]);
});
