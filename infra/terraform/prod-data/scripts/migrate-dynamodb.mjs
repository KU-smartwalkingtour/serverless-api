#!/usr/bin/env node
/**
 * 기존 계정 운영 DynamoDB 4개 테이블 -> ku-swt 멤버 계정 복제 및 정합성 검증 스크립트
 *
 * 특징:
 * - 추가 npm 의존성 없이 Node.js 기본 모듈과 aws CLI만 사용한다.
 * - Raw DynamoDB AttributeValue JSON을 그대로 Scan / BatchWriteItem 하여 타입 손실을 방지한다.
 * - 기본 모드는 --dry-run이며, 실제 쓰기는 --execute를 명시해야 실행된다.
 * - --verify-only(또는 --execute 완료 후 자동 실행)는 건수·기본 키·전체 속성 정합성을 대조한다.
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DEFAULT_TABLES = [
  'USER_TABLE',
  'AUTH_DATA_TABLE',
  'COURSE_DATA_TABLE',
  'USER_COURSE_TABLE',
];
const BATCH_SIZE = 25;
const MAX_RETRY = 5;

function printUsage() {
  console.log(`Usage: node migrate-dynamodb.mjs --source-profile <src> --target-profile <dst> [options]

Options:
  --source-profile <name>   기존 계정 읽기 프로파일 (예: ku-swt-for-agent, 필수)
  --target-profile <name>   ku-swt 멤버 계정 프로파일 (예: ku-swt-prod-admin, 필수)
  --tables <t1,t2,...>      대상 테이블 목록 (기본값: ${DEFAULT_TABLES.join(',')})
  --region <region>         AWS 리전 (기본값: ap-northeast-2)
  --dry-run                 원본 스캔 건수 및 배치 수만 확인 (기본값, 쓰기 없음)
  --verify-only             원본·대상 건수·키·속성 정합성만 검증 (쓰기 없음)
  --execute                 BatchWriteItem으로 복제 후 자동 검증
  -h, --help                도움말 출력`);
}

function parseArgs(argv) {
  const opts = {
    sourceProfile: '',
    targetProfile: '',
    tables: [...DEFAULT_TABLES],
    region: 'ap-northeast-2',
    mode: 'dry-run',
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--source-profile') {
      opts.sourceProfile = argv[++i] || '';
    } else if (arg === '--target-profile') {
      opts.targetProfile = argv[++i] || '';
    } else if (arg === '--tables') {
      opts.tables = (argv[++i] || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    } else if (arg === '--region') {
      opts.region = argv[++i] || 'ap-northeast-2';
    } else if (arg === '--dry-run') {
      opts.mode = 'dry-run';
    } else if (arg === '--verify-only') {
      opts.mode = 'verify-only';
    } else if (arg === '--execute') {
      opts.mode = 'execute';
    } else if (arg === '-h' || arg === '--help') {
      opts.help = true;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return opts;
}

function runAwsJson(profile, region, args) {
  const fullArgs = ['--profile', profile, '--region', region, ...args, '--output', 'json'];
  const stdout = execFileSync('aws', fullArgs, {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  return stdout.trim() ? JSON.parse(stdout) : {};
}

function describeKeyNames(profile, region, tableName) {
  const res = runAwsJson(profile, region, [
    'dynamodb',
    'describe-table',
    '--table-name',
    tableName,
  ]);
  const keySchema = res.Table?.KeySchema || [];
  const hashKey = keySchema.find((k) => k.KeyType === 'HASH')?.AttributeName;
  const rangeKey = keySchema.find((k) => k.KeyType === 'RANGE')?.AttributeName;
  if (!hashKey) {
    throw new Error(`Failed to resolve KeySchema for ${tableName}`);
  }
  return rangeKey ? [hashKey, rangeKey] : [hashKey];
}

function scanAllItems(profile, region, tableName, tmpDir) {
  const items = [];
  let exclusiveStartKey = null;

  do {
    const args = ['dynamodb', 'scan', '--table-name', tableName, '--consistent-read'];
    if (exclusiveStartKey) {
      const keyFile = path.join(tmpDir, `start-key-${tableName}.json`);
      fs.writeFileSync(keyFile, JSON.stringify(exclusiveStartKey));
      args.push('--exclusive-start-key', `file://${keyFile}`);
    }
    const page = runAwsJson(profile, region, args);
    if (Array.isArray(page.Items)) {
      items.push(...page.Items);
    }
    exclusiveStartKey = page.LastEvaluatedKey || null;
  } while (exclusiveStartKey);

  return items;
}

function canonicalize(value) {
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
  if (value && typeof value === 'object') {
    const sorted = {};
    for (const key of Object.keys(value).sort()) {
      sorted[key] = canonicalize(value[key]);
    }
    return sorted;
  }
  return value;
}

function itemKeySignature(item, keyNames) {
  return keyNames
    .map((k) => `${k}=${JSON.stringify(canonicalize(item[k]))}`)
    .join('|');
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function writeItemsInBatches(profile, region, tableName, items, tmpDir) {
  const reqFile = path.join(tmpDir, `batch-${tableName}.json`);
  let written = 0;

  for (let i = 0; i < items.length; i += BATCH_SIZE) {
    const chunk = items.slice(i, i + BATCH_SIZE);
    let requestItems = {
      [tableName]: chunk.map((item) => ({ PutRequest: { Item: item } })),
    };

    let attempt = 0;
    while (requestItems[tableName] && requestItems[tableName].length > 0) {
      fs.writeFileSync(reqFile, JSON.stringify(requestItems));
      const res = runAwsJson(profile, region, [
        'dynamodb',
        'batch-write-item',
        '--request-items',
        `file://${reqFile}`,
      ]);
      const unprocessed = res.UnprocessedItems?.[tableName] || [];
      if (unprocessed.length === 0) {
        break;
      }
      attempt += 1;
      if (attempt > MAX_RETRY) {
        throw new Error(
          `${tableName}: ${unprocessed.length} items remained unprocessed after ${MAX_RETRY} retries`,
        );
      }
      sleepSync(200 * 2 ** attempt);
      requestItems = { [tableName]: unprocessed };
    }

    written += chunk.length;
  }

  return written;
}

function verifyTable(sourceItems, targetItems, keyNames, tableName) {
  const srcMap = new Map();
  for (const item of sourceItems) {
    srcMap.set(itemKeySignature(item, keyNames), JSON.stringify(canonicalize(item)));
  }

  const dstMap = new Map();
  for (const item of targetItems) {
    dstMap.set(itemKeySignature(item, keyNames), JSON.stringify(canonicalize(item)));
  }

  let missingInTarget = 0;
  let extraInTarget = 0;
  let mismatchedItems = 0;

  for (const [key, srcJson] of srcMap.entries()) {
    if (!dstMap.has(key)) {
      missingInTarget += 1;
    } else if (dstMap.get(key) !== srcJson) {
      mismatchedItems += 1;
    }
  }

  for (const key of dstMap.keys()) {
    if (!srcMap.has(key)) {
      extraInTarget += 1;
    }
  }

  const ok =
    sourceItems.length === targetItems.length &&
    missingInTarget === 0 &&
    extraInTarget === 0 &&
    mismatchedItems === 0;

  const status = ok ? 'PASS' : 'FAIL';
  console.log(
    `[${status}] ${tableName}: source=${sourceItems.length}, target=${targetItems.length}, missing=${missingInTarget}, extra=${extraInTarget}, mismatch=${mismatchedItems}`,
  );
  return ok;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printUsage();
    return;
  }
  if (!opts.sourceProfile || !opts.targetProfile) {
    console.error('Error: --source-profile and --target-profile are required.');
    printUsage();
    process.exit(1);
  }
  if (opts.tables.length === 0) {
    console.error('Error: --tables must specify at least one table.');
    process.exit(1);
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ku-swt-ddb-migrate-'));
  let allOk = true;

  try {
    console.log(`=== DynamoDB 이관 도구 (mode: ${opts.mode}, region: ${opts.region}) ===`);

    for (const tableName of opts.tables) {
      const keyNames = describeKeyNames(opts.sourceProfile, opts.region, tableName);
      const sourceItems = scanAllItems(opts.sourceProfile, opts.region, tableName, tmpDir);

      if (opts.mode === 'dry-run') {
        const batches = Math.ceil(sourceItems.length / BATCH_SIZE);
        console.log(
          `[DRY-RUN] ${tableName}: ${sourceItems.length} items (keys: ${keyNames.join(', ')}, batches: ${batches})`,
        );
        continue;
      }

      if (opts.mode === 'execute') {
        const written = writeItemsInBatches(
          opts.targetProfile,
          opts.region,
          tableName,
          sourceItems,
          tmpDir,
        );
        console.log(`[WRITE] ${tableName}: ${written} items written to target`);
      }

      const targetItems = scanAllItems(opts.targetProfile, opts.region, tableName, tmpDir);
      const ok = verifyTable(sourceItems, targetItems, keyNames, tableName);
      if (!ok) {
        allOk = false;
      }
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  if (!allOk) {
    process.exit(1);
  }
}

try {
  main();
} catch (err) {
  console.error(`Error: ${err.message}`);
  process.exit(1);
}
