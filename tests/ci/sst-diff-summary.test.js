/**
 * #85: PR `sst diff` 요약기의 파싱·경고·비밀값 마스킹을 검증한다.
 */
const {
  COMMENT_MARKER,
  stripAnsi,
  redactSecrets,
  parseSstDiff,
  isHighRiskChange,
  formatSummary,
  formatForkSkipComment,
} = require('../../.github/scripts/sst-diff-summary');

describe('sst-diff-summary (#85)', () => {
  test('ANSI 코드가 섞인 기호·단어 형식 diff에서 자원 목록과 개수를 정확히 추출한다', () => {
    const rawDiff = [
      '\u001b[32m+  sst:aws:Function AuthFunction\u001b[0m',
      '|  ~  CoursesFunction aws:lambda/function:Function',
      '|  +- aws:apigatewayv2/route:Route CoursesRoute',
      '|  Deleted  OldRole aws:iam/role:Role',
      '   ~ environment: {',
      '       + NEW_VAR: "hello"',
      '     }',
      'Outputs:',
      '  api: "https://example.execute-api.ap-northeast-2.amazonaws.com"',
    ].join('\n');

    const changes = parseSstDiff(rawDiff);

    expect(changes).toEqual([
      { action: 'create', type: 'sst:aws:Function', name: 'AuthFunction' },
      { action: 'update', type: 'aws:lambda/function:Function', name: 'CoursesFunction' },
      { action: 'replace', type: 'aws:apigatewayv2/route:Route', name: 'CoursesRoute' },
      { action: 'delete', type: 'aws:iam/role:Role', name: 'OldRole' },
    ]);
  });

  test('비밀값 패턴이 섞인 가짜 diff를 요약해도 비밀값이 출력에 남지 않는다', () => {
    const fakeKma = 'FakeKmaKey9876543210SecretValueABCD';
    const fakeHex64 = 'a1b2c3d4e5f60718293a4b5c6d7e8f90123456789abcdef0123456789abcdef0';
    const fakeAccessKey = 'AKIAIOSFODNN7EXAMPLE';
    const fakeSecretKey = 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY';
    const fakeJwt =
      'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJ1c2VyMTIzIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c';
    const fakeGhToken = 'ghp_1234567890abcdefghijABCDEFGHIJ123456';
    const fakeAccountId = '123456789012';
    const fakePem = [
      '-----BEGIN PRIVATE KEY-----',
      'MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7testkey',
      '-----END PRIVATE KEY-----',
    ].join('\n');

    const leakyDiff = [
      `|  ~  aws:lambda/function:Function WeatherFunction`,
      `|     ~ environment: {`,
      `|         KMA_API_KEY: "${fakeKma}"`,
      `|         NMC_HOSPITAL_KEY: "${fakeHex64}"`,
      `|         AWS_ACCESS_KEY_ID: "${fakeAccessKey}"`,
      `|         AWS_SECRET_ACCESS_KEY: "${fakeSecretKey}"`,
      `|         JWT_SECRET: "${fakeJwt}"`,
      `|         TOKEN: "${fakeGhToken}"`,
      `|         ROLE_ARN: "arn:aws:iam::${fakeAccountId}:role/ku-swt-dev-Weather"`,
      `|         PRIVATE_KEY: "${fakePem}"`,
      `|       }`,
      `|  +  aws:lambda/function:Function func-${fakeHex64}`,
      'Outputs:',
      `  secretUrl: "https://example.com?auth=Bearer ${fakeJwt}"`,
      `  account: "${fakeAccountId}"`,
    ].join('\n');

    const summary = formatSummary({
      rawText: leakyDiff,
      exitCode: 0,
      stage: 'dev',
      commitSha: 'abcdef1234567',
    });

    expect(summary).toContain(COMMENT_MARKER);
    expect(summary).toContain('WeatherFunction');
    expect(summary).toContain('func-[REDACTED]');

    for (const secret of [
      fakeKma,
      fakeHex64,
      fakeAccessKey,
      fakeSecretKey,
      fakeJwt,
      fakeGhToken,
      fakeAccountId,
      'MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7testkey',
      'BEGIN PRIVATE KEY',
      'secretUrl',
    ]) {
      expect(summary).not.toContain(secret);
    }
  });

  test('redactSecrets는 비밀값은 가리고 정상 SST/AWS 자원 이름은 유지한다', () => {
    const input =
      'aws:iam/rolePolicy:RolePolicy CoursesFunctionRolePolicy ' +
      'KMA_API_KEY=secret12345 ' +
      'arn:aws:iam::123456789012:role/ku-swt-dev-AuthFunction ' +
      'Bearer mySuperSecretBearerToken123';

    const redacted = redactSecrets(input);

    expect(redacted).toContain('aws:iam/rolePolicy:RolePolicy');
    expect(redacted).toContain('CoursesFunctionRolePolicy');
    expect(redacted).toContain('KMA_API_KEY=[REDACTED]');
    expect(redacted).toContain('arn:aws:iam::[REDACTED]:role/ku-swt-dev-AuthFunction');
    expect(redacted).toContain('Bearer [REDACTED]');
    expect(redacted).not.toContain('secret12345');
    expect(redacted).not.toContain('123456789012');
    expect(redacted).not.toContain('mySuperSecretBearerToken123');
  });

  test('IAM·삭제·교체 변경이 있으면 최상단에 경고 배너를 붙인다', () => {
    const iamDiff = '|  ~  aws:iam/rolePolicy:RolePolicy CoursesPolicy\n|  +  sst:aws:Function Health';
    const summary = formatSummary({ rawText: iamDiff, exitCode: 0, stage: 'dev' });

    expect(summary).toContain('> [!WARNING]');
    expect(summary).toContain('IAM 변경 1건');
    expect(isHighRiskChange({ action: 'update', type: 'aws:iam/rolePolicy:RolePolicy', name: 'P' })).toBe(true);
    expect(isHighRiskChange({ action: 'delete', type: 'sst:aws:Function', name: 'F' })).toBe(true);
    expect(isHighRiskChange({ action: 'replace', type: 'sst:aws:Function', name: 'F' })).toBe(true);
  });

  test('일반 생성·변경만 있으면 경고 배너 없이 요약 표만 출력한다', () => {
    const safeDiff = '|  +  sst:aws:Function HealthFunction\n|  ~  sst:aws:Function DocsFunction';
    const summary = formatSummary({ rawText: safeDiff, exitCode: 0, stage: 'dev' });

    expect(summary).not.toContain('> [!WARNING]');
    expect(summary).toContain('| 생성 (`+`) | 1 |');
    expect(summary).toContain('| 변경 (`~`) | 1 |');
    expect(summary).toContain('| **합계** | **2** |');
  });

  test('변경이 없거나 sst diff가 실패해도 원문 stderr와 비밀값을 노출하지 않는다', () => {
    const noChange = formatSummary({ rawText: 'No changes', exitCode: 0, stage: 'dev' });
    expect(noChange).toContain('변경되는 AWS 자원이 없습니다.');

    const failed = formatSummary({
      rawText: 'Error: failed KMA_API_KEY=supersecret999 AKIAIOSFODNN7EXAMPLE',
      exitCode: 1,
      stage: 'dev',
    });
    expect(failed).toContain('종료 코드 `1`');
    expect(failed).not.toContain('supersecret999');
    expect(failed).not.toContain('AKIAIOSFODNN7EXAMPLE');
  });

  test('stripAnsi와 포크 PR 생략 댓글 형식이 올바르다', () => {
    expect(stripAnsi('\u001b[31merror\u001b[0m')).toBe('error');
    const forkComment = formatForkSkipComment();
    expect(forkComment).toContain(COMMENT_MARKER);
    expect(forkComment).toContain('포크 PR은 OIDC 토큰이 발급되지 않으므로');
  });
});
