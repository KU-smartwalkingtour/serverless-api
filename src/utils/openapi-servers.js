/**
 * #113: OpenAPI 명세의 servers를 요청이 들어온 API로 정한다.
 *
 * 전에는 servers가 production API Gateway 주소로 고정돼 있어, 개인·dev 스테이지의 /api-docs에서
 * "Try it out"을 누르면 production으로 요청이 갔다. 이제 그 명세를 내려준 API의 도메인을 쓴다.
 *
 * - 도메인: event.requestContext.domainName(HTTP API v2가 넣는다). 없으면 Host 헤더(대소문자 무시).
 * - 호스트 형식(영문·숫자·점·하이픈, 포트 선택)이 아니거나 없으면 servers를 넣지 않는다. 이때 Swagger UI는
 *   페이지를 연 주소를 기준으로 요청한다. production 주소로 되돌아가는 경로는 두지 않는다.
 * - 형식 검사는 보안 검사이기도 하다. 이 값은 Swagger UI HTML의 <script> 안에 들어간다.
 * - 커스텀 도메인(#93)으로 바꿔도 domainName을 따라가므로 코드 변경이 필요 없다.
 */

/** RFC 1123 호스트 이름(라벨 1~63자, 전체 253자 이하)과 선택적 포트. */
const HOST_PATTERN =
  /^(?=.{1,253}(?::\d{1,5})?$)[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*(?::\d{1,5})?$/;

const headerOf = (headers, name) => {
  const entry = Object.entries(headers || {}).find(([key]) => key.toLowerCase() === name);
  return entry ? entry[1] : undefined;
};

/** 요청이 들어온 호스트. 형식이 맞지 않으면 null. */
const requestHostOf = (event) => {
  const host = event?.requestContext?.domainName || headerOf(event?.headers, 'host');
  return typeof host === 'string' && HOST_PATTERN.test(host) ? host.toLowerCase() : null;
};

/**
 * 명세에 이 요청의 servers를 넣은 새 객체를 돌려준다. 원본 명세는 바꾸지 않는다.
 * 호스트를 정할 수 없으면 servers 없이 돌려준다.
 */
const withRequestServers = (spec, event) => {
  const { servers: _ignored, ...rest } = spec;
  const host = requestHostOf(event);
  return host ? { ...rest, servers: [{ url: `https://${host}`, description: '이 API' }] } : rest;
};

module.exports = { requestHostOf, withRequestServers };
