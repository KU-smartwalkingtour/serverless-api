#!/usr/bin/env bash
set -euo pipefail

# ku-swt 멤버 계정용 AWS SSO 세션 및 프로파일 일괄 등록 + 로그인 스크립트
# - SSO Start URL과 12자리 계정 ID는 대화형 프롬프트로만 입력받는다.
# - ~/.aws/config(또는 AWS_CONFIG_FILE)에서 ku-swt 관련 섹션만 멱등 갱신하며 다른 프로파일은 유지한다.
# - 기본으로 ku-swt-dev, ku-swt-prod-ro, ku-swt-prod-admin 3개를 등록한다.

INCLUDE_ADMIN=true
SKIP_LOGIN=false
SSO_SESSION_NAME="ku-swt-sso"
SSO_REGION="ap-northeast-2"
CONFIG_FILE="${AWS_CONFIG_FILE:-${HOME}/.aws/config}"

usage() {
  cat <<'EOF'
Usage: setup-sso-profiles.sh [options]

Options:
  --without-admin   ku-swt-prod-admin을 제외하고 ku-swt-dev, ku-swt-prod-ro만 등록
  --skip-login      ~/.aws/config 갱신만 수행하고 aws sso login은 건너뜀
  -h, --help        도움말 출력

Environment:
  AWS_CONFIG_FILE   기본 ~/.aws/config 대신 사용할 설정 파일 경로
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --without-admin)
      INCLUDE_ADMIN=false
      shift
      ;;
    --skip-login)
      SKIP_LOGIN=true
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown argument: $1" >&2
      usage >&2
      exit 1
      ;;
  esac
done

if ! command -v aws >/dev/null 2>&1; then
  echo "Error: aws CLI를 찾을 수 없습니다." >&2
  exit 1
fi

if ! command -v node >/dev/null 2>&1; then
  echo "Error: node를 찾을 수 없습니다." >&2
  exit 1
fi

echo "=== ku-swt AWS SSO 프로파일 등록 ==="
echo "대상 설정 파일: ${CONFIG_FILE}"
if [[ "$INCLUDE_ADMIN" == "true" ]]; then
  echo "등록 프로파일: ku-swt-dev, ku-swt-prod-ro, ku-swt-prod-admin"
else
  echo "등록 프로파일: ku-swt-dev, ku-swt-prod-ro"
fi
echo ""

# 1. SSO Start URL 입력 및 검증
while true; do
  read -r -p "SSO Start URL (예: https://d-xxxxxxxxxx.awsapps.com/start): " SSO_START_URL
  SSO_START_URL=$(printf '%s' "$SSO_START_URL" | sed -E 's/^[[:space:]]+|[[:space:]]+$//g')
  if [[ "$SSO_START_URL" =~ ^https://[^[:space:]]+$ ]]; then
    break
  fi
  echo "올바른 https:// URL 형식으로 입력해 주세요." >&2
done

# 2. ku-swt 멤버 계정 ID 입력 및 검증
while true; do
  read -r -p "ku-swt 멤버 계정 ID (12자리 숫자): " SSO_ACCOUNT_ID
  SSO_ACCOUNT_ID=$(printf '%s' "$SSO_ACCOUNT_ID" | sed -E 's/^[[:space:]]+|[[:space:]]+$//g')
  if [[ "$SSO_ACCOUNT_ID" =~ ^[0-9]{12}$ ]]; then
    break
  fi
  echo "계정 ID는 12자리 숫자로 입력해 주세요." >&2
done

# 3. ~/.aws/config의 ku-swt 관련 섹션만 멱등 갱신 (기존 타 프로파일 유지)
CONFIG_DIR=$(dirname "$CONFIG_FILE")
mkdir -p "$CONFIG_DIR"
chmod 700 "$CONFIG_DIR" 2>/dev/null || true

SSO_SESSION_NAME="$SSO_SESSION_NAME" \
SSO_START_URL="$SSO_START_URL" \
SSO_REGION="$SSO_REGION" \
SSO_ACCOUNT_ID="$SSO_ACCOUNT_ID" \
INCLUDE_ADMIN="$INCLUDE_ADMIN" \
CONFIG_FILE="$CONFIG_FILE" \
node -e '
const fs = require("node:fs");
const path = require("node:path");

const configFile = process.env.CONFIG_FILE;
const sessionName = process.env.SSO_SESSION_NAME;
const startUrl = process.env.SSO_START_URL;
const region = process.env.SSO_REGION;
const accountId = process.env.SSO_ACCOUNT_ID;
const includeAdmin = process.env.INCLUDE_ADMIN === "true";

const normalizeHeader = (h) => h.trim().replace(/\s+/g, " ");

const desiredSections = new Map([
  [
    `[sso-session ${sessionName}]`,
    [
      `[sso-session ${sessionName}]`,
      `sso_start_url = ${startUrl}`,
      `sso_region = ${region}`,
      `sso_registration_scopes = sso:account:access`,
    ],
  ],
  [
    "[profile ku-swt-dev]",
    [
      "[profile ku-swt-dev]",
      `sso_session = ${sessionName}`,
      `sso_account_id = ${accountId}`,
      `sso_role_name = DevDeveloper`,
      `region = ${region}`,
      `output = json`,
    ],
  ],
  [
    "[profile ku-swt-prod-ro]",
    [
      "[profile ku-swt-prod-ro]",
      `sso_session = ${sessionName}`,
      `sso_account_id = ${accountId}`,
      `sso_role_name = ProdReadOnly`,
      `region = ${region}`,
      `output = json`,
    ],
  ],
]);

if (includeAdmin) {
  desiredSections.set("[profile ku-swt-prod-admin]", [
    "[profile ku-swt-prod-admin]",
    `sso_session = ${sessionName}`,
    `sso_account_id = ${accountId}`,
    `sso_role_name = ProdInfraAdmin`,
    `region = ${region}`,
    `output = json`,
  ]);
}

const existing = fs.existsSync(configFile)
  ? fs.readFileSync(configFile, "utf8")
  : "";

const lines = existing ? existing.replace(/\r\n/g, "\n").split("\n") : [];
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

const trimTrailingEmpty = (arr) => {
  const out = [...arr];
  while (out.length > 0 && out[out.length - 1].trim() === "") {
    out.pop();
  }
  return out;
};

const replaced = new Set();
const outBlocks = [];

const cleanPreamble = trimTrailingEmpty(preamble);
if (cleanPreamble.length > 0) {
  outBlocks.push(cleanPreamble.join("\n"));
}

for (const sec of sections) {
  if (desiredSections.has(sec.header)) {
    if (!replaced.has(sec.header)) {
      outBlocks.push(desiredSections.get(sec.header).join("\n"));
      replaced.add(sec.header);
    }
  } else {
    outBlocks.push(trimTrailingEmpty(sec.lines).join("\n"));
  }
}

for (const [header, secLines] of desiredSections.entries()) {
  if (!replaced.has(header)) {
    outBlocks.push(secLines.join("\n"));
  }
}

const output = outBlocks.join("\n\n") + "\n";
const targetPath = fs.existsSync(configFile) ? fs.realpathSync(configFile) : configFile;
const tmpPath = path.join(path.dirname(targetPath), `.aws-config.tmp.${process.pid}.${Date.now()}`);
try {
  fs.writeFileSync(tmpPath, output, { mode: 0o600 });
  fs.renameSync(tmpPath, targetPath);
} catch (err) {
  try {
    fs.rmSync(tmpPath, { force: true });
  } catch {}
  throw err;
}
'

chmod 600 "$CONFIG_FILE" 2>/dev/null || true

echo ""
echo "[OK] ${CONFIG_FILE} 갱신 완료"

if [[ "$SKIP_LOGIN" == "true" ]]; then
  echo "(--skip-login 지정으로 aws sso login을 건너뜁니다.)"
  exit 0
fi

echo ""
echo "=== AWS SSO 로그인 실행 (session: ${SSO_SESSION_NAME}) ==="
aws sso login --sso-session "$SSO_SESSION_NAME"

echo ""
echo "[OK] SSO 로그인 완료. 필요 시 아래 명령으로 권한 경계를 검증하세요:"
echo "  ./infra/terraform/org/scripts/verify-sso-boundaries.sh --profile ku-swt-dev"
echo "  ./infra/terraform/org/scripts/verify-sso-boundaries.sh --profile ku-swt-prod-ro"
if [[ "$INCLUDE_ADMIN" == "true" ]]; then
  echo "  ./infra/terraform/org/scripts/verify-sso-boundaries.sh --profile ku-swt-prod-admin"
fi
