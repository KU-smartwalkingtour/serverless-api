#!/usr/bin/env node
// PR 양식 검사: 제목, Closes 1개, 필수 절, 커밋 메시지, 보호 파일 변경 사유.
// AGENTS.md 6절과 .claude/protected-paths.json을 기준으로 한다.

import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
const pr = event.pull_request;
const title = pr.title || '';
const body = pr.body || '';
const errors = [];
const warnings = [];

// 1. 제목: 연결 이슈 제목 그대로, "[Type] 내용"
if (!/^\[[A-Za-z]+\] \S/.test(title)) errors.push(`PR 제목은 "[Type] 내용" 형식이어야 한다(연결 이슈 제목 그대로). 지금: ${title}`);

// 2. Closes 정확히 1개
const closes = body.match(/\b(close[sd]?|fix(e[sd])?|resolve[sd]?) #\d+/gi) || [];
if (closes.length !== 1) errors.push(`본문에 "Closes #번호"가 정확히 1개 있어야 한다. 지금 ${closes.length}개.`);

// 3. 필수 절
for (const h of ['## 변경 요약', '## 테스트', '## 발표·보고서용 근거', '## 보호 파일 변경'])
  if (!body.includes(h)) errors.push(`본문에 "${h}" 절이 없다. .github/pull_request_template.md를 쓴다.`);

// 4. 커밋 메시지
const base = pr.base.sha;
const head = pr.head.sha;
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const subjects = git('log', '--format=%s', `${base}..${head}`).split('\n').filter(Boolean);
const COMMIT = /^(feat|fix|refactor|test|docs|chore|build|ci|perf|style|revert): .+ \(#[0-9]+\)$/;
for (const s of subjects)
  if (!/^(Merge |Revert ")/.test(s) && !COMMIT.test(s)) errors.push(`커밋 메시지 양식 위반: "${s}" (양식: <type>: <요약> (#이슈번호))`);

// 5. 보호 파일
const rules = JSON.parse(readFileSync('.claude/protected-paths.json', 'utf8'));
const toRe = (g) =>
  new RegExp('^' + g.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*/g, '\u0000').replace(/\*/g, '[^/]*').replace(/\u0000/g, '.*') + '$');
const hit = (f, list) => list.find((r) => toRe(r.path).test(f) && !(r.except || []).some((e) => toRe(e).test(f)));
const changed = git('diff', '--name-only', `${base}...${head}`).split('\n').filter(Boolean);
const section = (body.split('## 보호 파일 변경')[1] || '').split('\n## ')[0].replace(/<!--[\s\S]*?-->/g, '').trim();
const reasonGiven = section && section !== '없음';
const touched = changed.map((f) => ({ f, deny: hit(f, rules.deny), ask: hit(f, rules.ask) })).filter((x) => x.deny || x.ask);

if (touched.length && !reasonGiven)
  errors.push(`보호 파일을 바꿨다(${touched.map((x) => x.f).join(', ')}). 본문 "## 보호 파일 변경" 절에 파일과 이유를 적는다.`);
const deniedFiles = touched.filter((x) => x.deny).map((x) => x.f);
if (reasonGiven && deniedFiles.length)
  warnings.push(`편집 금지 파일 변경(${deniedFiles.join(', ')}): 하네스 변경 PR인지 리뷰어가 확인한다.`);
if (touched.length === 0 && reasonGiven) warnings.push('보호 파일을 바꾸지 않았는데 "보호 파일 변경" 절이 채워져 있다.');

for (const w of warnings) console.log(`::warning::${w}`);
for (const e of errors) console.log(`::error::${e}`);
console.log(`검사: 커밋 ${subjects.length}개, 바뀐 파일 ${changed.length}개, 보호 파일 ${touched.length}개, 오류 ${errors.length}개`);
process.exit(errors.length ? 1 : 0);
