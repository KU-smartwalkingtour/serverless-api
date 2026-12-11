const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const workflow = readFileSync(join(__dirname, '../../.github/workflows/deploy.yml'), 'utf8');
const deployJob = workflow.match(/^  deploy-dev:\n((?:^ {4}.*\n|^\n)*)/m)?.[1] ?? '';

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
    expect(deployJob).toContain('SMOKE_TOKEN: ${{ secrets.SMOKE_TOKEN }}');
    expect(deployJob.match(/^ {10}set -o pipefail$/gm)).toHaveLength(2);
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
