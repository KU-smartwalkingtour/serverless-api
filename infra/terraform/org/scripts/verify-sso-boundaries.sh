#!/usr/bin/env bash
set -euo pipefail

# ku-swt 멤버 계정 SSO 프로파일 권한 경계 검증 스크립트 (읽기 전용)
# 사용 예:
#   ./verify-sso-boundaries.sh --profile ku-swt-dev
#   ./verify-sso-boundaries.sh --profile ku-swt-prod-ro
#   ./verify-sso-boundaries.sh --profile ku-swt-prod-admin

PROFILE=""
ALLOWED_REGION="ap-northeast-2"
SECONDARY_ALLOWED_REGION="us-east-1"
DENIED_REGION="us-west-2"

usage() {
  cat <<'EOF'
Usage: verify-sso-boundaries.sh --profile <aws-sso-profile> [options]

Options:
  --profile <name>         검증할 로컬 AWS SSO 프로파일 이름 (필수)
  --allowed-region <reg>   허용 기본 리전 (기본값: ap-northeast-2)
  --denied-region <reg>    SCP 차단 확인용 비허용 리전 (기본값: us-west-2)
  -h, --help               도움말 출력
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --profile)
      PROFILE="${2:-}"
      shift 2
      ;;
    --allowed-region)
      ALLOWED_REGION="${2:-}"
      shift 2
      ;;
    --denied-region)
      DENIED_REGION="${2:-}"
      shift 2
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

if [[ -z "$PROFILE" ]]; then
  echo "Error: --profile is required." >&2
  usage >&2
  exit 1
fi

PASS_COUNT=0
FAIL_COUNT=0

pass() {
  echo "[PASS] $1"
  PASS_COUNT=$((PASS_COUNT + 1))
}

fail() {
  echo "[FAIL] $1" >&2
  FAIL_COUNT=$((FAIL_COUNT + 1))
}

echo "=== SSO 권한 경계 검증 (profile: ${PROFILE}) ==="

# 1. SSO 세션 및 자격 증명 확인 (계정 ID는 마스킹 출력)
if IDENTITY_ARN=$(aws sts get-caller-identity --profile "$PROFILE" --region "$ALLOWED_REGION" --query 'Arn' --output text 2>&1); then
  MASKED_ARN=$(printf '%s' "$IDENTITY_ARN" | sed -E 's/[0-9]{12}/************/g')
  pass "1) STS 자격 증명 확인: ${MASKED_ARN}"
else
  fail "1) STS 자격 증명 실패 (먼저 'aws sso login --profile ${PROFILE}' 실행 필요): ${IDENTITY_ARN}"
  exit 1
fi

# 2. 허용 리전(ap-northeast-2) 정상 조회 확인
if aws dynamodb list-tables --profile "$PROFILE" --region "$ALLOWED_REGION" --output json >/dev/null 2>&1; then
  pass "2) 허용 리전(${ALLOWED_REGION}) DynamoDB 목록 조회 성공"
else
  fail "2) 허용 리전(${ALLOWED_REGION}) DynamoDB 목록 조회 실패"
fi

# 3. CloudFront·ACM용 보조 허용 리전(us-east-1) 정상 조회 확인
if aws acm list-certificates --profile "$PROFILE" --region "$SECONDARY_ALLOWED_REGION" --output json >/dev/null 2>&1; then
  pass "3) 보조 허용 리전(${SECONDARY_ALLOWED_REGION}) ACM 목록 조회 성공"
else
  fail "3) 보조 허용 리전(${SECONDARY_ALLOWED_REGION}) ACM 목록 조회 실패"
fi

# 4. 허용 외 리전(us-west-2) SCP 차단 확인
if ERR_OUT=$(aws dynamodb list-tables --profile "$PROFILE" --region "$DENIED_REGION" 2>&1 >/dev/null); then
  fail "4) 비허용 리전(${DENIED_REGION}) 조회가 차단되지 않았습니다 (SCP 확인 필요)"
else
  if printf '%s' "$ERR_OUT" | grep -Eqi 'AccessDenied|not authorized|explicit deny|service control policy'; then
    pass "4) 비허용 리전(${DENIED_REGION}) SCP 차단 확인"
  else
    fail "4) 비허용 리전(${DENIED_REGION}) 오류 원인이 권한 차단이 아닙니다: ${ERR_OUT}"
  fi
fi

# 5. Management 계정 Organizations 조회 차단 확인
if ERR_OUT=$(aws organizations list-accounts --profile "$PROFILE" --region "$SECONDARY_ALLOWED_REGION" 2>&1 >/dev/null); then
  fail "5) Organizations 계정 목록 조회가 허용되었습니다 (Management 계정 격리 확인 필요)"
else
  if printf '%s' "$ERR_OUT" | grep -Eqi 'AccessDenied|AWSOrganizationsNotInUse|not authorized'; then
    pass "5) Organizations 조회 차단 확인 (멤버 계정 격리)"
  else
    fail "5) Organizations 조회 오류 원인이 예상과 다릅니다: ${ERR_OUT}"
  fi
fi

echo "=== 검증 완료: PASS=${PASS_COUNT}, FAIL=${FAIL_COUNT} ==="
if [[ "$FAIL_COUNT" -gt 0 ]]; then
  exit 1
fi
