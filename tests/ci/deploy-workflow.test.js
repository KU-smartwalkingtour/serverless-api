const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const workflow = readFileSync(join(__dirname, '../../.github/workflows/deploy.yml'), 'utf8');
const deployJob = workflow.match(/^  deploy-dev:\n((?:^ {4}.*\n|^\n)*)/m)?.[1] ?? '';
const productionJob = workflow.match(/^  deploy-production:\n((?:^ {4}.*\n|^\n)*)/m)?.[1] ?? '';

describe('dev deployment workflow (#86)', () => {
  test('master push와 수동 실행에만 반응하고 CI를 재사용한다', () => {
    expect(workflow).toMatch(/^on:\n  push:\n    branches: \[master\]\n  workflow_dispatch:\n\n/m);
    expect(workflow).toMatch(/^permissions:\n  contents: read\n\n/m);
    expect(workflow).toMatch(/^jobs:\n  test:\n    uses: \.\/\.github\/workflows\/ci\.yml\s*$/m);
  });

  test('테스트 통과 후 dev 환경에서 OIDC로 한 번에 하나씩 배포한다', () => {
    expect(deployJob).toMatch(/^    needs: test$/m);
    expect(deployJob).toMatch(/^    environment: dev$/m);
    expect(deployJob).toMatch(/^    permissions:\n      id-token: write\n      contents: read$/m);
    expect(deployJob).toMatch(
      /^    concurrency:\n      group: deploy-dev\n      cancel-in-progress: false$/m,
    );
    expect(deployJob).toMatch(/^        uses: aws-actions\/configure-aws-credentials@v4$/m);
    expect(deployJob).toContain('role-to-assume: ${{ secrets.AWS_DEPLOY_ROLE_ARN }}');
  });

  test('dev 배포 URL로 스모크를 실행하고 실패 시에도 결과를 요약한다', () => {
    expect(deployJob).toMatch(
      /id: deploy\b[\s\S]*npx sst deploy --stage dev[\s\S]*id: smoke\b[\s\S]*node tests\/smoke\/smoke\.js[\s\S]*if: always\(\)[\s\S]*GITHUB_STEP_SUMMARY/,
    );
    expect(deployJob).toContain('API_URL: ${{ steps.deploy.outputs.api_url }}');
    expect(deployJob.match(/^ {10}set -o pipefail$/gm)).toHaveLength(2);
  });

  test('스모크 계정으로 로그인해 받은 토큰을 마스킹하고 dev에서만 쓰기 검사를 한다 (#99)', () => {
    expect(deployJob).toContain('SMOKE_EMAIL: ${{ secrets.SMOKE_EMAIL }}');
    expect(deployJob).toContain('SMOKE_PASSWORD: ${{ secrets.SMOKE_PASSWORD }}');
    expect(deployJob).toContain('SMOKE_COURSE_ID: ${{ vars.SMOKE_COURSE_ID }}');
    expect(deployJob).toContain('new URL("/auth/login", base)');
    expect(deployJob).toMatch(/echo "::add-mask::\$SMOKE_TOKEN"\n {10}export SMOKE_TOKEN\n {10}node tests\/smoke\/smoke\.js/);
    expect(deployJob).toContain('--write --stage dev --course-id "$SMOKE_COURSE_ID"');
    // 토큰은 비밀값으로 저장하지 않고 매 배포마다 로그인해 받는다. 명령줄 인자로도 넘기지 않는다.
    expect(deployJob).not.toContain('secrets.SMOKE_TOKEN');
    expect(deployJob).not.toMatch(/smoke\.js[^\n]*\$SMOKE_TOKEN/);
  });

  test.each([
    /AWS_ACCESS_KEY_ID/,
    /AWS_SECRET_ACCESS_KEY/,
    /JWT_SECRET/,
    /src\/layers/,
    /\bsed\s/,
    /(?:>>?|\btee)\s*["']?(?:\.\/)?\.env\b/,
  ])('레거시 배포 패턴 %s을 사용하지 않는다', (pattern) => {
    expect(workflow).not.toMatch(pattern);
  });
});

describe('production deployment workflow (#87)', () => {
  test('dev 성공 후 production 환경에서 한 번에 하나씩 배포한다', () => {
    expect(productionJob).toMatch(/^    name: deploy-production$/m);
    expect(productionJob).toMatch(/^    needs: deploy-dev$/m);
    expect(productionJob).toMatch(/^    environment: production$/m);
    expect(productionJob).toMatch(/^    permissions:\n      id-token: write\n      contents: read$/m);
    expect(productionJob).toMatch(
      /^    concurrency:\n      group: deploy-production\n      cancel-in-progress: false$/m,
    );
  });

  test('production 환경의 배포 역할을 OIDC로 사용한다', () => {
    expect(productionJob).toMatch(/^        uses: aws-actions\/configure-aws-credentials@v4$/m);
    expect(productionJob).toContain('role-to-assume: ${{ secrets.AWS_DEPLOY_ROLE_ARN }}');
  });

  test('배포 URL로 읽기 전용 스모크를 실행하고 실패 시에도 결과를 요약한다', () => {
    expect(productionJob).toMatch(
      /id: deploy\b[\s\S]*npx sst deploy --stage production[\s\S]*id: smoke\b[\s\S]*if: always\(\)[\s\S]*GITHUB_STEP_SUMMARY/,
    );
    expect(productionJob).toContain(
      [
        '        id: smoke',
        '        env:',
        '          API_URL: ${{ steps.deploy.outputs.api_url }}',
        '        run: |',
        '          set -o pipefail',
        '          node tests/smoke/smoke.js "$API_URL" | tee "$RUNNER_TEMP/smoke-prod-output.txt"',
      ].join('\n'),
    );
    expect(productionJob).toMatch(/^          set -o pipefail\n          trap .*\n          npx sst deploy --stage production/m);
    expect(productionJob).not.toContain('--write');
    expect(productionJob).not.toContain('SMOKE_TOKEN');
  });

  test('운영 문서에 revert 롤백 절차가 있다', () => {
    const rollback = readFileSync(join(__dirname, '../../docs/operations/ROLLBACK.md'), 'utf8');
    expect(rollback).toContain('git revert -m 1 <merge-commit-sha>');
  });
});
