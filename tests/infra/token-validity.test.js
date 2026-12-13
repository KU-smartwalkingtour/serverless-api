/**
 * #59 · D12(P3 4절): 탈퇴 뒤에도 이미 발급된 access token은 API Gateway JWT Authorizer를 만료 전까지 통과한다.
 * 그 시간을 15분으로 줄였는지 sst.config.ts를 AWS 없이 평가해 확인한다. 실제 토큰 만료는 dev에서 사람이 확인한다.
 */
const { loadSstConfig } = require('../helpers/load-sst-config');

describe.each(['dev', 'production'])('%s stage User Pool Client', (stage) => {
  let client;
  beforeAll(async () => {
    const { userPoolClients } = await loadSstConfig({
      stage,
      env: { KMA_API_KEY: 'kma-fixture', NMC_HOSPITAL_KEY: 'nmc-fixture' },
    });
    client = userPoolClients.UserPoolClient.transform.client;
  });

  test('access token 유효기간은 15분이다', () => {
    expect(client.accessTokenValidity).toBe(15);
    expect(client.tokenValidityUnits).toEqual({ accessToken: 'minutes' });
  });

  test('ID·refresh token 유효기간과 인증 흐름은 바꾸지 않는다(기본값)', () => {
    expect(client.idTokenValidity).toBeUndefined();
    expect(client.refreshTokenValidity).toBeUndefined();
    expect(client.explicitAuthFlows).toEqual([
      'ALLOW_USER_PASSWORD_AUTH',
      'ALLOW_REFRESH_TOKEN_AUTH',
    ]);
  });
});
