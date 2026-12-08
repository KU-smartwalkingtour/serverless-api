#!/usr/bin/env node
// 팀 공통 PreToolUse 가드.
// - 파일 편집: .claude/protected-paths.json의 deny는 차단, ask는 사용자 확인.
// - Bash: production 배포, 운영 AWS 쓰기, 데이터 스크립트 실행, 강제 push, 훅 우회, 비밀값 읽기를 막는다.
// 결정은 Claude Code 훅 JSON(permissionDecision: deny | ask)으로 돌려준다. 해당 없음이면 아무것도 출력하지 않는다.

import { readFileSync } from 'node:fs';
import path from 'node:path';

const input = JSON.parse(readFileSync(0, 'utf8') || '{}');
const root = process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd();
const rules = JSON.parse(readFileSync(path.join(root, '.claude/protected-paths.json'), 'utf8'));

function decide(decision, reason) {
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: decision,
        permissionDecisionReason: `[팀 하네스] ${reason}`,
      },
    }),
  );
  process.exit(0);
}

function globToRegExp(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*' && glob[i + 1] === '*') {
      re += '.*';
      i++;
    } else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

function matchRule(rel, list) {
  return list.find(
    (r) => globToRegExp(r.path).test(rel) && !(r.except || []).some((e) => globToRegExp(e).test(rel)),
  );
}

const isSecret = (r) => r && r.path.startsWith('.env');

const tool = input.tool_name || '';
const ti = input.tool_input || {};

// ---------- 파일 도구 ----------
const filePath = ti.file_path || ti.notebook_path;
if (filePath) {
  const rel = path.relative(root, path.resolve(root, filePath)).split(path.sep).join('/');
  if (rel.startsWith('..')) process.exit(0); // 저장소 밖 파일은 관여하지 않는다

  const denied = matchRule(rel, rules.deny);
  if (tool === 'Read' || tool === 'Grep' || tool === 'Glob') {
    if (isSecret(denied)) decide('deny', `${rel}: ${denied.reason}`);
    process.exit(0);
  }
  if (denied) decide('deny', `${rel} 은(는) 보호 파일이라 편집할 수 없다. ${denied.reason}`);
  const asked = matchRule(rel, rules.ask);
  if (asked) decide('ask', `${rel} 은(는) 공용 파일이다. ${asked.reason} 이 이슈에서 꼭 바꿔야 하는지 확인해 달라.`);
  process.exit(0);
}

// ---------- Bash ----------
const cmd = (ti.command || '').replace(/\s+/g, ' ');
if (!cmd) process.exit(0);

const DENY = [
  [/--stage[= ]+prod/i, 'production stage 명령은 금지다. 배포는 사람이 직접 한다.'],
  [/\b(yarn|npm run|npm|pnpm)( run)? (deploy|destroy)(?![:\w-])/, 'package.json의 deploy/destroy는 production 대상이다. 금지.'],
  [/\bgit push\b.*(--force|--force-with-lease|\s-f\b)/, '강제 push는 금지다.'],
  [/\bgit push\b.*\b(master|main)\b/, 'master에 직접 push하지 않는다. 브랜치를 push하고 PR을 연다.'],
  [/\bgit commit\b.*(--no-verify|\s-n\b)/, '커밋 양식 훅을 우회하지 않는다. 메시지를 양식에 맞게 고친다.'],
  [/\bgit config\b.*core\.hookspath/i, '훅 경로는 하네스가 관리한다.'],
  [/\bgh pr merge\b/, 'PR 병합은 리뷰 후 사람이 한다.'],
  [/\bgh repo (delete|edit|rename|archive)\b/, '저장소 설정은 바꾸지 않는다.'],
  [/\baws dynamodb (put-item|update-item|delete-item|batch-write-item|transact-write-items|execute-statement|batch-execute-statement|execute-transaction|delete-table|update-table|create-table|delete-backup|restore-table\S*|update-time-to-live|update-continuous-backups|import-table)\b/, '운영 DynamoDB 쓰기 명령은 금지다(dev도 운영 테이블을 쓴다, F10 #54).'],
  [/\baws s3 (rm|mv|rb)\b/, 'S3 삭제·이동은 금지다.'],
  [/\baws s3api (put|delete|restore|copy)-/, 'S3 쓰기는 금지다.'],
  [/\baws cognito-idp (admin-|delete-|update-|sign-up|confirm-|create-|change-|forgot-|set-)/, 'Cognito 사용자·풀 변경은 금지다.'],
  [/\baws lambda (update-|delete-|publish-|put-|add-|remove-|create-|invoke)/, 'Lambda를 직접 바꾸거나 호출하지 않는다.'],
  [/\baws (iam|cloudformation|apigatewayv2|apigateway|cloudfront|wafv2|route53|acm|sns|cloudwatch|logs) (create|delete|update|put|attach|detach|tag|untag)/, 'AWS 자원 변경은 금지다.'],
  [/\bterraform (apply|destroy|import|state|taint)\b/, 'Terraform 변경은 리팩터링 범위 밖이다.'],
  [/\bnode( -r \S+)? (\S*\/)?scripts\/(seed|fetch)-/, '데이터 적재·수집 스크립트는 운영 데이터와 실제 API 키를 쓴다. 실행 금지.'],
  [/(^|[\s'"=/<])\.env(?!\.example)(\.[\w-]+)?(?=$|[\s'";|&)>])/, '.env(비밀값) 파일을 명령으로 다루지 않는다. 변수 이름은 .env.example을 본다.'],
];

const ASK = [
  [/\b(yarn|npm run|npm|pnpm)( run)? (deploy:dev|destroy:dev|dev)\b|\bsst (deploy|dev|remove|refresh|unlock|secret)\b/, 'SST 배포·실행 명령이다. 주의: #54가 병합되기 전에는 dev stage도 운영 테이블(USER_TABLE 등)을 쓴다. 정말 실행할지 확인해 달라.'],
  [/\baws s3 (cp|sync)\b/, 'S3 복사 명령이다. 버킷에 쓰는 방향이면 거절해 달라.'],
  [/\baws\b/, 'AWS 계정(운영 데이터 포함)에 접근하는 명령이다. 읽기 전용인지 확인해 달라.'],
  [/\bgit (reset --hard|clean -[a-z]*f|checkout -- \.|restore \.)/, '작업 내용을 지우는 명령이다. 확인해 달라.'],
  [/\bgh api\b.*(-X|--method) ?(DELETE|PUT|PATCH)\b/i, 'GitHub 자원을 바꾸는 API 호출이다. 확인해 달라.'],
];

for (const [re, reason] of DENY) if (re.test(cmd)) decide('deny', reason);

// Bash로 보호 파일을 고치는 우회(sed -i, 리다이렉트, mv/cp/rm 등)를 막는다.
const WRITE_OPS = /(\bsed -i|\bperl -[a-z]*i|>>?|\btee\b|\bmv\b|\bcp\b|\brm\b|\btruncate\b|\bgit (checkout|restore)\b)/;
if (WRITE_OPS.test(cmd)) {
  const literal = (p) => p.split('*')[0];
  for (const r of rules.deny) if (literal(r.path) && cmd.includes(literal(r.path)))
    decide('deny', `명령이 보호 파일(${r.path})을 바꿀 수 있다. ${r.reason}`);
  for (const r of rules.ask) if (literal(r.path) && cmd.includes(literal(r.path)))
    decide('ask', `명령이 공용 파일(${r.path})을 바꿀 수 있다. ${r.reason}`);
}

for (const [re, reason] of ASK) if (re.test(cmd)) decide('ask', reason);
process.exit(0);
