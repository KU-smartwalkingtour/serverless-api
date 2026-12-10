#!/usr/bin/env bash
set -euo pipefail

# 기존 계정 GPX S3 버킷 -> ku-swt 멤버 계정 S3 버킷 복사 및 오브젝트 대조 스크립트
# 서로 다른 AWS 프로파일 간 복사를 위해 임시 로컬 디렉터리를 경유한다.
# 기본 모드는 --dry-run이며, 실제 복사는 --execute를 명시해야 실행된다.

SOURCE_PROFILE=""
TARGET_PROFILE=""
SOURCE_BUCKET="ku-smartwalkingtour-seoultrail-gpxstorage-bucket"
TARGET_BUCKET="ku-swt-production-gpx"
REGION="ap-northeast-2"
MODE="dry-run"

usage() {
  cat <<'EOF'
Usage: migrate-s3-gpx.sh --source-profile <src> --target-profile <dst> [options]

Options:
  --source-profile <name>   기존 계정 읽기 프로파일 (예: ku-swt-for-agent, 필수)
  --target-profile <name>   ku-swt 멤버 계정 프로파일 (예: ku-swt-prod-admin, 필수)
  --source-bucket <name>    원본 S3 버킷 (기본값: ku-smartwalkingtour-seoultrail-gpxstorage-bucket)
  --target-bucket <name>    대상 S3 버킷 (기본값: ku-swt-production-gpx)
  --region <region>         AWS 리전 (기본값: ap-northeast-2)
  --dry-run                 원본 오브젝트 목록·건수·크기만 점검 (기본값, 쓰기 없음)
  --verify-only             원본과 대상 버킷의 오브젝트 키·크기 일치 여부만 검증 (쓰기 없음)
  --execute                 로컬 임시 디렉터리 경유 s3 sync 실행 후 자동 검증
  -h, --help                도움말 출력
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --source-profile)
      SOURCE_PROFILE="${2:-}"
      shift 2
      ;;
    --target-profile)
      TARGET_PROFILE="${2:-}"
      shift 2
      ;;
    --source-bucket)
      SOURCE_BUCKET="${2:-}"
      shift 2
      ;;
    --target-bucket)
      TARGET_BUCKET="${2:-}"
      shift 2
      ;;
    --region)
      REGION="${2:-}"
      shift 2
      ;;
    --dry-run)
      MODE="dry-run"
      shift
      ;;
    --verify-only)
      MODE="verify-only"
      shift
      ;;
    --execute)
      MODE="execute"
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

if [[ -z "$SOURCE_PROFILE" || -z "$TARGET_PROFILE" ]]; then
  echo "Error: --source-profile and --target-profile are required." >&2
  usage >&2
  exit 1
fi

TMP_DIR=$(mktemp -d)
cleanup() {
  rm -rf "$TMP_DIR"
}
trap cleanup EXIT

list_bucket_manifest() {
  local profile="$1"
  local bucket="$2"
  local out_file="$3"

  aws s3api list-objects-v2 \
    --profile "$profile" \
    --region "$REGION" \
    --bucket "$bucket" \
    --query 'Contents[].{Key:Key,Size:Size}' \
    --output json > "${out_file}.raw.json"

  node -e '
    const fs = require("node:fs");
    const raw = JSON.parse(fs.readFileSync(process.argv[1], "utf8") || "null") || [];
    raw.sort((a, b) => a.Key.localeCompare(b.Key));
    const lines = raw.map((o) => `${o.Key}\t${o.Size}`);
    fs.writeFileSync(process.argv[2], lines.join("\n") + (lines.length ? "\n" : ""));
    const totalBytes = raw.reduce((acc, o) => acc + Number(o.Size || 0), 0);
    console.log(JSON.stringify({ count: raw.length, totalBytes }));
  ' "${out_file}.raw.json" "$out_file"
}

verify_buckets() {
  echo "=== S3 오브젝트 정합성 검증 ==="
  local src_summary dst_summary
  src_summary=$(list_bucket_manifest "$SOURCE_PROFILE" "$SOURCE_BUCKET" "${TMP_DIR}/source.tsv")
  dst_summary=$(list_bucket_manifest "$TARGET_PROFILE" "$TARGET_BUCKET" "${TMP_DIR}/target.tsv")

  echo "Source (${SOURCE_BUCKET}): ${src_summary}"
  echo "Target (${TARGET_BUCKET}): ${dst_summary}"

  if diff -u "${TMP_DIR}/source.tsv" "${TMP_DIR}/target.tsv" > "${TMP_DIR}/diff.txt"; then
    echo "[PASS] 원본과 대상 S3 버킷의 오브젝트 키 및 크기가 100% 일치합니다."
  else
    echo "[FAIL] 원본과 대상 S3 버킷 간 차이가 발견되었습니다:" >&2
    head -n 40 "${TMP_DIR}/diff.txt" >&2
    exit 1
  fi
}

case "$MODE" in
  dry-run)
    echo "=== S3 이관 Dry-Run (쓰기 없음) ==="
    src_summary=$(list_bucket_manifest "$SOURCE_PROFILE" "$SOURCE_BUCKET" "${TMP_DIR}/source.tsv")
    echo "Source (${SOURCE_BUCKET}): ${src_summary}"
    echo "Target (${TARGET_BUCKET}) 대상 복사 예정. 실제 실행은 --execute 옵션을 사용하세요."
    ;;
  verify-only)
    verify_buckets
    ;;
  execute)
    echo "=== S3 GPX 이관 실행 (${SOURCE_BUCKET} -> ${TARGET_BUCKET}) ==="
    STAGING_DIR="${TMP_DIR}/staging"
    mkdir -p "$STAGING_DIR"

    echo "[1/3] 원본 버킷 다운로드 중..."
    aws s3 sync "s3://${SOURCE_BUCKET}" "$STAGING_DIR" \
      --profile "$SOURCE_PROFILE" \
      --region "$REGION"

    echo "[2/3] 대상 버킷 업로드 중..."
    aws s3 sync "$STAGING_DIR" "s3://${TARGET_BUCKET}" \
      --profile "$TARGET_PROFILE" \
      --region "$REGION"

    echo "[3/3] 이관 결과 검증 중..."
    verify_buckets
    ;;
esac
