#!/usr/bin/env node
// SessionStart 훅: 커밋 양식 훅을 켜고, 지금 브랜치와 내 담당 이슈를 세션 맥락으로 넣는다.
// 실패해도 세션을 막지 않는다(네트워크, gh 로그인 문제 등).

import { execFileSync } from 'node:child_process';

const REPO = 'KU-smartwalkingtour/serverless-api';
const run = (cmd, args) => {
  try {
    return execFileSync(cmd, args, { encoding: 'utf8', timeout: 8000, stdio: ['ignore', 'pipe', 'ignore'] }).trimEnd();
  } catch {
    return null;
  }
};

const out = ['[팀 하네스] AGENTS.md의 규칙을 따른다. 이슈 작업은 /my-issue 로 시작한다.'];

// 1. 커밋 양식·push 검사 훅 경로
if (run('git', ['config', '--get', 'core.hooksPath']) !== '.githooks') {
  out.push(run('git', ['config', 'core.hooksPath', '.githooks']) !== null
    ? '- git 훅 경로를 .githooks로 설정했다(커밋 양식, master push 차단).'
    : '- 경고: git 훅 경로 설정 실패. 사용자에게 `git config core.hooksPath .githooks` 실행을 안내한다.');
}

// 2. 작업 트리 상태
const branch = run('git', ['branch', '--show-current']);
const dirty = run('git', ['status', '--porcelain']);
out.push(`- 현재 브랜치: ${branch || '(알 수 없음)'}${dirty ? ` / 커밋 안 된 변경 ${dirty.split('\n').length}개` : ''}`);
if (branch === 'master' || branch === 'main') out.push('- master에서는 작업하지 않는다. 이슈 브랜치를 만든다.');

// 3. 내 담당 이슈 (담당자 지정 + 본문의 "담당: ...(@login)" 표기)
const login = run('gh', ['api', 'user', '-q', '.login']);
if (!login) {
  out.push('- gh 로그인을 확인하지 못했다. 이슈 작업 전에 사용자에게 `gh auth login`을 안내한다.');
} else {
  const fields = ['--json', 'number,title', '-q', '.[] | "  #\\(.number) \\(.title)"'];
  const assigned = run('gh', ['issue', 'list', '-R', REPO, '--state', 'open', '--assignee', '@me', '--limit', '30', ...fields]) || '';
  const mentioned = run('gh', ['issue', 'list', '-R', REPO, '--state', 'open', '--search', `"@${login}" in:body`, '--limit', '30', ...fields]) || '';
  const mine = [...new Set([...assigned.split('\n'), ...mentioned.split('\n')].filter(Boolean))].sort(
    (a, b) => Number(a.match(/#(\d+)/)[1]) - Number(b.match(/#(\d+)/)[1]),
  );
  out.push(`- GitHub 계정: ${login} / 열린 담당 이슈 ${mine.length}개${mine.length ? '\n' + mine.join('\n') : ''}`);
}

process.stdout.write(out.join('\n') + '\n');
