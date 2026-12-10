#!/usr/bin/env node
/**
 * ku-swt 멤버 계정용 AWS SSO 세션 및 프로파일 일괄 등록 + 로그인 스크립트 (macOS / Windows / Linux 공용)
 *
 * 특징:
 * - 추가 npm 의존성 없이 Node.js 기본 모듈과 aws CLI만 사용한다.
 * - SSO Start URL과 12자리 계정 ID는 대화형 프롬프트로만 입력받는다.
 * - ~/.aws/config(Windows: %USERPROFILE%\.aws\config, 또는 AWS_CONFIG_FILE)에서
 *   ku-swt 관련 섹션만 원자적·멱등 갱신하며 다른 프로파일·주석·심볼릭 링크는 유지한다.
 * - 기본으로 ku-swt-dev, ku-swt-prod-ro, ku-swt-prod-admin 3개를 등록한다.
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline/promises';

const SSO_SESSION_NAME = 'ku-swt-sso';
const SSO_REGION = 'ap-northeast-2';

function printUsage() {
  console.log(`Usage: node setup-sso-profiles.mjs [options]

Options:
  --without-admin   ku-swt-prod-admin을 제외하고 ku-swt-dev, ku-swt-prod-ro만 등록
  --skip-login      AWS config 갱신만 수행하고 aws sso login은 건너뜀
  -h, --help        도움말 출력

Environment:
  AWS_CONFIG_FILE   기본 ~/.aws/config 대신 사용할 설정 파일 경로`);
}

function parseArgs(argv) {
  const opts = {
    includeAdmin: true,
    skipLogin: false,
    help: false,
  };

  for (const arg of argv) {
    if (arg === '--without-admin') {
      opts.includeAdmin = false;
    } else if (arg === '--skip-login') {
      opts.skipLogin = true;
    } else if (arg === '-h' || arg === '--help') {
      opts.help = true;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return opts;
}

function createPrompter() {
  if (process.stdin.isTTY) {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
    });
    return {
      async ask(question) {
        try {
          return await rl.question(question);
        } catch {
          return null;
        }
      },
      close() {
        rl.close();
      },
    };
  }

  const raw = fs.readFileSync(0, 'utf8');
  const queue = raw.length > 0 ? raw.replace(/\r\n/g, '\n').split('\n') : [];
  if (queue.length > 0 && queue[queue.length - 1] === '') {
    queue.pop();
  }
  let idx = 0;

  return {
    async ask(question) {
      process.stdout.write(question);
      if (idx >= queue.length) {
        return null;
      }
      const answer = queue[idx];
      idx += 1;
      return answer;
    },
    close() {},
  };
}

function normalizeHeader(header) {
  return header.trim().replace(/\s+/g, ' ');
}

function trimTrailingEmpty(arr) {
  const out = [...arr];
  while (out.length > 0 && out[out.length - 1].trim() === '') {
    out.pop();
  }
  return out;
}

function upsertAwsConfig({ configFile, startUrl, accountId, includeAdmin }) {
  const desiredSections = new Map([
    [
      `[sso-session ${SSO_SESSION_NAME}]`,
      [
        `[sso-session ${SSO_SESSION_NAME}]`,
        `sso_start_url = ${startUrl}`,
        `sso_region = ${SSO_REGION}`,
        `sso_registration_scopes = sso:account:access`,
      ],
    ],
    [
      '[profile ku-swt-dev]',
      [
        '[profile ku-swt-dev]',
        `sso_session = ${SSO_SESSION_NAME}`,
        `sso_account_id = ${accountId}`,
        `sso_role_name = DevDeveloper`,
        `region = ${SSO_REGION}`,
        `output = json`,
      ],
    ],
    [
      '[profile ku-swt-prod-ro]',
      [
        '[profile ku-swt-prod-ro]',
        `sso_session = ${SSO_SESSION_NAME}`,
        `sso_account_id = ${accountId}`,
        `sso_role_name = ProdReadOnly`,
        `region = ${SSO_REGION}`,
        `output = json`,
      ],
    ],
  ]);

  if (includeAdmin) {
    desiredSections.set('[profile ku-swt-prod-admin]', [
      '[profile ku-swt-prod-admin]',
      `sso_session = ${SSO_SESSION_NAME}`,
      `sso_account_id = ${accountId}`,
      `sso_role_name = ProdInfraAdmin`,
      `region = ${SSO_REGION}`,
      `output = json`,
    ]);
  }

  const configDir = path.dirname(configFile);
  fs.mkdirSync(configDir, { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(configDir, 0o700);
  } catch {
    // Windows 등 POSIX 권한 미지원 환경 무시
  }

  const existing = fs.existsSync(configFile) ? fs.readFileSync(configFile, 'utf8') : '';
  const lines = existing ? existing.replace(/\r\n/g, '\n').split('\n') : [];
  const preamble = [];
  const sections = [];
  let current = null;

  for (const line of lines) {
    const headerMatch = line.match(/^\s*(\[[^\]]+\])(?:\s*(?:[#;].*)?)?$/);
    if (headerMatch) {
      current = { header: normalizeHeader(headerMatch[1]), lines: [line] };
      sections.push(current);
    } else if (current) {
      current.lines.push(line);
    } else {
      preamble.push(line);
    }
  }

  const replaced = new Set();
  const outBlocks = [];

  const cleanPreamble = trimTrailingEmpty(preamble);
  if (cleanPreamble.length > 0) {
    outBlocks.push(cleanPreamble.join('\n'));
  }

  for (const sec of sections) {
    if (desiredSections.has(sec.header)) {
      if (!replaced.has(sec.header)) {
        outBlocks.push(desiredSections.get(sec.header).join('\n'));
        replaced.add(sec.header);
      }
    } else {
      outBlocks.push(trimTrailingEmpty(sec.lines).join('\n'));
    }
  }

  for (const [header, secLines] of desiredSections.entries()) {
    if (!replaced.has(header)) {
      outBlocks.push(secLines.join('\n'));
    }
  }

  const output = `${outBlocks.join('\n\n')}\n`;
  const targetPath = fs.existsSync(configFile) ? fs.realpathSync(configFile) : configFile;
  const tmpPath = path.join(
    path.dirname(targetPath),
    `.aws-config.tmp.${process.pid}.${Date.now()}`,
  );

  try {
    fs.writeFileSync(tmpPath, output, { mode: 0o600 });
    fs.renameSync(tmpPath, targetPath);
    try {
      fs.chmodSync(targetPath, 0o600);
    } catch {
      // Windows 등 POSIX 권한 미지원 환경 무시
    }
  } catch (err) {
    try {
      fs.rmSync(tmpPath, { force: true });
    } catch {
      // ignore cleanup error
    }
    throw err;
  }
}

function runAwsSsoLogin() {
  const res = spawnSync('aws', ['sso', 'login', '--sso-session', SSO_SESSION_NAME], {
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });

  if (res.error) {
    throw new Error(`aws CLI 실행 실패 (aws CLI 설치 여부 확인): ${res.error.message}`);
  }
  if (res.status !== 0) {
    process.exit(res.status || 1);
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printUsage();
    return;
  }

  const configFile = process.env.AWS_CONFIG_FILE || path.join(os.homedir(), '.aws', 'config');

  console.log('=== ku-swt AWS SSO 프로파일 등록 ===');
  console.log(`대상 설정 파일: ${configFile}`);
  console.log(
    opts.includeAdmin
      ? '등록 프로파일: ku-swt-dev, ku-swt-prod-ro, ku-swt-prod-admin'
      : '등록 프로파일: ku-swt-dev, ku-swt-prod-ro',
  );
  console.log('');

  const prompter = createPrompter();
  let startUrl = '';
  let accountId = '';

  try {
    while (true) {
      const answer = await prompter.ask(
        'SSO Start URL (예: https://d-xxxxxxxxxx.awsapps.com/start): ',
      );
      if (answer === null) {
        throw new Error('입력이 중단되어 설정 파일을 변경하지 않고 종료합니다.');
      }
      const trimmed = answer.trim();
      if (/^https:\/\/\S+$/.test(trimmed)) {
        startUrl = trimmed;
        break;
      }
      console.error('올바른 https:// URL 형식으로 입력해 주세요.');
    }

    while (true) {
      const answer = await prompter.ask('ku-swt 멤버 계정 ID (12자리 숫자): ');
      if (answer === null) {
        throw new Error('입력이 중단되어 설정 파일을 변경하지 않고 종료합니다.');
      }
      const trimmed = answer.trim();
      if (/^[0-9]{12}$/.test(trimmed)) {
        accountId = trimmed;
        break;
      }
      console.error('계정 ID는 12자리 숫자로 입력해 주세요.');
    }
  } finally {
    prompter.close();
  }

  upsertAwsConfig({
    configFile,
    startUrl,
    accountId,
    includeAdmin: opts.includeAdmin,
  });

  console.log('');
  console.log(`[OK] ${configFile} 갱신 완료`);

  if (opts.skipLogin) {
    console.log('(--skip-login 지정으로 aws sso login을 건너뜁니다.)');
    return;
  }

  console.log('');
  console.log(`=== AWS SSO 로그인 실행 (session: ${SSO_SESSION_NAME}) ===`);
  runAwsSsoLogin();

  console.log('');
  console.log('[OK] SSO 로그인 완료');
}

main().catch((err) => {
  console.error(`Error: ${err.message}`);
  process.exit(1);
});
