#!/usr/bin/env node
/**
 * PR마다 dev 기준 `sst diff` 출력을 요약해 PR 댓글 본문을 생성한다 (#85).
 *
 * 공개 저장소 보안 원칙:
 * - diff 원문, Lambda 환경 변수, Outputs, Secret 값, 12자리 AWS 계정 ID는 출력하지 않는다.
 * - 알려진 비밀값 패턴과 긴 무작위 문자열은 `[REDACTED]`로 치환한다.
 */

const fs = require('node:fs');
const path = require('node:path');

const COMMENT_MARKER = '<!-- ku-swt-sst-diff-summary -->';
const MAX_LISTED_RESOURCES = 50;

const KNOWN_SECRET_KEYS = [
  'AWS_ACCESS_KEY_ID',
  'AWS_SECRET_ACCESS_KEY',
  'AWS_SESSION_TOKEN',
  'AWS_ACCOUNT_ID',
  'AWS_DEPLOY_ROLE_ARN',
  'AWS_DIFF_ROLE_ARN',
  'KMA_API_KEY',
  'AIRKOREA_API_KEY',
  'DURUNUBI_SERVICE_KEY',
  'SEOUL_TRAIL_API_KEY',
  'NMC_HOSPITAL_KEY',
  'MEDICAL_FACILITIES_API_KEY',
  'JWT_SECRET',
  'SMOKE_TOKEN',
  'SMOKE_PASSWORD',
  'DOCKERHUB_TOKEN',
  'EC2_SSH_KEY',
];

const ACTION_MAP = {
  '+': 'create',
  create: 'create',
  created: 'create',
  '~': 'update',
  update: 'update',
  updated: 'update',
  '-': 'delete',
  delete: 'delete',
  deleted: 'delete',
  '+-': 'replace',
  '-+': 'replace',
  '++': 'replace',
  '--': 'replace',
  replace: 'replace',
  replaced: 'replace',
};

const ACTION_LABEL = {
  create: '생성 (+)',
  update: '변경 (~)',
  replace: '교체 (+-)',
  delete: '삭제 (-)',
};

const RESOURCE_TYPE_RE = /^[a-z][a-z0-9-]*:[a-zA-Z0-9_./-]+:[a-zA-Z0-9_.-]+$/;
const RESOURCE_LINE_RE =
  /^\s*(?:[|│]\s*)?(Created|Create|Updated|Update|Deleted|Delete|Replaced|Replace|\+-|-\+|\+\+|--|[+~-])\s+(\S+)\s+(\S+)(?:\s.*)?$/;

const stripAnsi = (text) =>
  String(text ?? '').replace(
    // eslint-disable-next-line no-control-regex
    /[\u001b\u009b][[()#;?]*(?:[0-9]{1,4}(?:;[0-9]{0,4})*)?[0-9A-ORZcf-nqry=><~]/g,
    '',
  );

const redactSecrets = (text) => {
  let out = String(text ?? '');

  // PEM 개인키 블록
  out = out.replace(
    /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    '[REDACTED]',
  );

  // 알려진 비밀값 이름 및 일반 비밀 키워드 키-값 쌍
  const knownKeysPattern = KNOWN_SECRET_KEYS.join('|');
  out = out.replace(
    new RegExp(
      `(["']?(?:${knownKeysPattern})["']?\\s*[:=]\\s*)(?:"[^"]*"|'[^']*'|[^\\s,;\\]}]+)`,
      'gi',
    ),
    '$1[REDACTED]',
  );
  out = out.replace(
    /(["']?[a-z0-9_]*(?:api_key|apikey|secret_key|client_secret|private_key|access_key|auth_key|authkey|service_key|servicekey|password|passwd|secret|token)["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;\]}]+)/gi,
    '$1[REDACTED]',
  );

  // AWS Access Key ID
  out = out.replace(/\b(?:AKIA|ASIA|ABIA|ACCA)[A-Z0-9]{16}\b/g, '[REDACTED]');

  // ARN 내부의 12자리 AWS 계정 ID
  out = out.replace(/(arn:aws[^:]*:[^:]*:[^:]*:)(\d{12})(:)/g, '$1[REDACTED]$3');

  // JWT / GitHub 토큰 / Authorization 헤더 토큰
  out = out.replace(
    /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
    '[REDACTED]',
  );
  out = out.replace(
    /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b|\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
    '[REDACTED]',
  );
  out = out.replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 [REDACTED]');

  // 32자 이상 hex 키
  out = out.replace(/\b[0-9a-fA-F]{32,}\b/g, '[REDACTED]');

  // 24자 이상 숫자+대소문자 또는 Base64 기호가 섞인 긴 무작위 토큰
  out = out.replace(
    /(?<![A-Za-z0-9_+/=-])(?=[A-Za-z0-9_+/=-]{24,}(?![A-Za-z0-9_+/=-]))(?=.*\d)(?:(?=.*[a-z])(?=.*[A-Z])|(?=.*[+/=]))[A-Za-z0-9_+/=-]+/g,
    '[REDACTED]',
  );

  return out;
};

const parseSstDiff = (rawText) => {
  const clean = stripAnsi(rawText);
  const lines = clean.split(/\r?\n/);
  const changes = [];
  const seen = new Set();

  for (const line of lines) {
    if (/^\s*(?:[|│]\s*)?Outputs\s*:/i.test(line)) {
      break;
    }

    const match = line.match(RESOURCE_LINE_RE);
    if (!match) continue;

    const action = ACTION_MAP[match[1].toLowerCase()];
    if (!action) continue;

    const tokenA = match[2];
    const tokenB = match[3];
    let type = '';
    let name = '';

    if (RESOURCE_TYPE_RE.test(tokenA)) {
      type = tokenA;
      name = tokenB;
    } else if (RESOURCE_TYPE_RE.test(tokenB)) {
      name = tokenA;
      type = tokenB;
    } else {
      continue;
    }

    const safeType = redactSecrets(type);
    const safeName = redactSecrets(name);
    const dedupeKey = `${action}|${safeType}|${safeName}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    changes.push({ action, type: safeType, name: safeName });
  }

  return changes;
};

const isHighRiskChange = (item) =>
  item.action === 'delete' ||
  item.action === 'replace' ||
  /iam/i.test(item.type) ||
  /iam/i.test(item.name);

const countActions = (changes) => {
  const counts = { create: 0, update: 0, replace: 0, delete: 0 };
  for (const item of changes) {
    if (Object.prototype.hasOwnProperty.call(counts, item.action)) {
      counts[item.action] += 1;
    }
  }
  return counts;
};

const formatForkSkipComment = () =>
  [
    COMMENT_MARKER,
    '## SST Diff 요약 (`dev` 기준)',
    '',
    '포크 PR은 OIDC 토큰이 발급되지 않으므로 `dev` 기준 `sst diff`를 생략합니다.',
  ].join('\n');

const formatSummary = ({ rawText = '', exitCode = 0, stage = 'dev', commitSha = '' } = {}) => {
  const safeStage = redactSecrets(stage);
  const shortSha = commitSha ? redactSecrets(String(commitSha).slice(0, 7)) : '';
  const lines = [COMMENT_MARKER, `## SST Diff 요약 (\`${safeStage}\` 기준)`];

  if (exitCode !== 0) {
    lines.push(
      '',
      `> [!NOTE]`,
      `> \`sst diff --stage ${safeStage}\` 실행이 종료 코드 \`${exitCode}\`로 완료되지 않았습니다(\`${safeStage}\` 미배포·bootstrap 미완료 또는 권한 확인 필요).`,
      '> 공개 저장소 보안상 원문 로그와 출력값은 생략되었습니다.',
    );
    if (shortSha) {
      lines.push('', `대상 커밋: \`${shortSha}\``);
    }
    return redactSecrets(lines.join('\n'));
  }

  const changes = parseSstDiff(rawText);
  const counts = countActions(changes);
  const highRisk = changes.filter(isHighRiskChange);

  if (highRisk.length > 0) {
    const iamCount = highRisk.filter((c) => /iam/i.test(c.type) || /iam/i.test(c.name)).length;
    const deleteCount = counts.delete;
    const replaceCount = counts.replace;
    const reasons = [];
    if (iamCount > 0) reasons.push(`IAM 변경 ${iamCount}건`);
    if (deleteCount > 0) reasons.push(`삭제 ${deleteCount}건`);
    if (replaceCount > 0) reasons.push(`교체 ${replaceCount}건`);
    lines.push(
      '',
      '> [!WARNING]',
      `> **주의가 필요한 자원 변경이 포함되어 있습니다** (${reasons.join(', ')}). 머지 전 영향 범위를 확인하세요.`,
    );
  }

  lines.push(
    '',
    '| 동작 | 개수 |',
    '|---|---:|',
    `| 생성 (\`+\`) | ${counts.create} |`,
    `| 변경 (\`~\`) | ${counts.update} |`,
    `| 교체 (\`+-\`) | ${counts.replace} |`,
    `| 삭제 (\`-\`) | ${counts.delete} |`,
    `| **합계** | **${changes.length}** |`,
  );

  if (changes.length === 0) {
    lines.push('', `\`${safeStage}\` 기준 변경되는 AWS 자원이 없습니다.`);
  } else {
    lines.push('', '| 동작 | 자원 종류 | 자원 이름 |', '|---|---|---|');
    const visible = changes.slice(0, MAX_LISTED_RESOURCES);
    for (const item of visible) {
      lines.push(`| ${ACTION_LABEL[item.action]} | \`${item.type}\` | \`${item.name}\` |`);
    }
    if (changes.length > MAX_LISTED_RESOURCES) {
      lines.push('', `외 ${changes.length - MAX_LISTED_RESOURCES}건의 자원 변경은 생략되었습니다.`);
    }
  }

  const footerParts = ['원문 diff·환경 변수·Secret·출력값은 공개 저장소 보안상 생략되었습니다.'];
  if (shortSha) footerParts.unshift(`대상 커밋: \`${shortSha}\``);
  lines.push('', `_${footerParts.join(' · ')}_`);

  return redactSecrets(lines.join('\n'));
};

const parseArgs = (argv) => {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (flag === '--fork-skip') {
      args.forkSkip = true;
    } else if (flag.startsWith('--') && i + 1 < argv.length) {
      args[flag.slice(2)] = argv[i + 1];
      i += 1;
    }
  }
  return args;
};

if (require.main === module) {
  const args = parseArgs(process.argv.slice(2));
  const summary = args.forkSkip
    ? formatForkSkipComment()
    : formatSummary({
        rawText: args.input ? fs.readFileSync(args.input, 'utf8') : '',
        exitCode: args['exit-code'] !== undefined ? Number(args['exit-code']) : 0,
        stage: args.stage || 'dev',
        commitSha: args.sha || '',
      });

  if (args.output) {
    fs.mkdirSync(path.dirname(args.output), { recursive: true });
    fs.writeFileSync(args.output, `${summary}\n`, 'utf8');
  } else {
    process.stdout.write(`${summary}\n`);
  }
}

module.exports = {
  COMMENT_MARKER,
  stripAnsi,
  redactSecrets,
  parseSstDiff,
  isHighRiskChange,
  formatSummary,
  formatForkSkipComment,
};
