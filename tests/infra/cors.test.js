/**
 * #134: API Gateway HTTP API의 CORS 설정.
 * 브라우저 클라이언트(Swagger UI 등)가 Idempotency-Key(#57)를 보내고, 출처 상태(#64, D16)와 멱등 경고(#57)
 * 응답 헤더를 JS에서 읽을 수 있어야 한다. 네이티브 모바일 앱은 CORS를 거치지 않는다.
 * sst.config.ts는 AWS·SST 없이 평가한다. 배포 후 실제 사전 요청(OPTIONS) 응답은 이 테스트로 대신할 수 없다.
 */
const { loadSstConfig } = require('../helpers/load-sst-config');
const { SOURCE_STATUS_HEADER } = require('../../services/safety-info/http/sourceStatus');

// #57(PR #133)의 services/user-activity/handler.js IDEMPOTENCY_WARNING_HEADER와 같다.
const IDEMPOTENCY_WARNING_HEADER = 'X-Idempotency-Warning';
const lower = (values = []) => values.map((v) => v.toLowerCase());

describe.each(['dev', 'production'])('%s stage', (stage) => {
  let cors;
  beforeAll(async () => {
    const { apis } = await loadSstConfig({
      stage,
      env: { KMA_API_KEY: 'kma-fixture', NMC_HOSPITAL_KEY: 'nmc-fixture' },
    });
    cors = apis.Api.cors;
  });

  test('요청 헤더 Idempotency-Key를 허용한다 (사전 요청에서 거부되지 않음)', () => {
    expect(lower(cors.allowHeaders)).toContain('idempotency-key');
  });

  test('응답 헤더 X-Source-Status, X-Idempotency-Warning을 브라우저 JS에 노출한다', () => {
    expect(lower(cors.exposeHeaders)).toEqual(
      expect.arrayContaining(lower([SOURCE_STATUS_HEADER, IDEMPOTENCY_WARNING_HEADER])),
    );
  });

  test('기존 허용 출처·메서드·헤더는 그대로다', () => {
    expect(cors.allowOrigins).toEqual(['*']);
    expect(cors.allowMethods).toEqual(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']);
    expect(cors.allowHeaders).toEqual(
      expect.arrayContaining(['Content-Type', 'Authorization', 'X-Amz-Date', 'X-Api-Key']),
    );
  });

  test('자격 증명(쿠키) 허용은 켜지 않는다 (allowOrigins "*"와 함께 쓸 수 없다)', () => {
    expect(cors.allowCredentials).toBeUndefined();
  });
});
