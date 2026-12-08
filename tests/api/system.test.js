/**
 * #40 응답 스냅샷: 인증 없는 시스템 Route (health, api-docs 2개).
 * api-docs 본문은 수십 KB라 본문 전체 대신 길이와 SHA-256을 기록한다. 한 글자만 바뀌어도 실패한다.
 * describe 이름은 sst.config.ts의 routeKey와 같아야 한다(route-coverage.test.js가 확인).
 */
const { invoke, useFixedClock } = require('../helpers/api-harness');

const crypto = require('crypto');

const health = require('../../src/functions/health');
const docsUi = require('../../src/functions/docs');
const docsJson = require('../../src/functions/docs/json');

useFixedClock();

const sha256 = (text) => crypto.createHash('sha256').update(text, 'utf8').digest('hex');

describe('GET /health', () => {
  test('200 정상', async () => {
    expect(await invoke(health.handler, 'GET /health', { userId: null })).toMatchSnapshot();
  });
});

describe('GET /api-docs', () => {
  test('200 정상: Swagger UI HTML', async () => {
    const res = await invoke(docsUi.handler, 'GET /api-docs', { userId: null });
    expect({
      statusCode: res.statusCode,
      headers: res.headers,
      bodyLength: res.body.length,
      bodySha256: sha256(res.body),
      startsWith: res.body.slice(0, 15),
    }).toMatchSnapshot();
  });
});

describe('GET /api-docs/json', () => {
  test('200 정상: OpenAPI JSON', async () => {
    const res = await invoke(docsJson.handler, 'GET /api-docs/json', { userId: null });
    expect({
      statusCode: res.statusCode,
      headers: res.headers,
      bodySha256: sha256(JSON.stringify(res.body)),
      openapi: res.body.openapi,
      info: res.body.info,
      paths: Object.fromEntries(
        Object.entries(res.body.paths).map(([path, ops]) => [path, Object.keys(ops)]),
      ),
    }).toMatchSnapshot();
  });
});
