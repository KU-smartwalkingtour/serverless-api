# `ku-swt` 멤버 계정 운영 데이터 인프라 및 이관 런북 (`prod-data`)

기존 Management 계정의 `prod` 데이터(S3 GPX, DynamoDB 4개 테이블)를 `ku-swt` 멤버 계정으로 안전하게 이관하기 위한 Terraform 구성과 실행 절차서다.

- 계정 공통 기반(AWS Budgets, ACM, SES, 추후 `#83` OIDC/Role)은 변경 영향 범위를 분리하기 위해 [`../foundation/`](../foundation/)에서 별도 State로 관리한다.
- 모든 AWS 쓰기 명령(`terraform apply`, 데이터 복제, IAM 정리)은 `AGENTS.md` 2절에 따라 사람이 직접 실행한다.

---

## 1. 사전 검증: 팀원 전원 SSO 권한 경계 확인

각 팀원이 온보딩 스크립트로 로컬 SSO 프로파일(`ku-swt-dev`, `ku-swt-prod-ro`, `ku-swt-prod-admin`)을 등록·로그인한 뒤 읽기 전용 검증 스크립트를 실행한다.

```bash
node infra/terraform/org/scripts/setup-sso-profiles.mjs
./infra/terraform/org/scripts/verify-sso-boundaries.sh --profile ku-swt-dev
./infra/terraform/org/scripts/verify-sso-boundaries.sh --profile ku-swt-prod-ro
./infra/terraform/org/scripts/verify-sso-boundaries.sh --profile ku-swt-prod-admin
```

확인 항목:
- `ap-northeast-2`, `us-east-1` 정상 조회
- 허용 외 리전(`us-west-2`) SCP 차단
- `organizations list-accounts` 차단(Management 계정 미노출)

---

## 2. `foundation` 적용: AWS Budgets 월 비용 알림 설정

```bash
aws sso login --profile ku-swt-prod-admin
cd infra/terraform/foundation
cp terraform.tfvars.example terraform.tfvars
# terraform.tfvars에 실제 budget_alert_emails 입력 (기본 월 $10, 실적 50/80/100% + 예측 100%)
# 도메인 만료 상태에서는 enable_domain_resources = false 유지
terraform init
terraform plan
terraform apply
```

---

## 3. `prod-data` 적용: 운영 S3 GPX 버킷 및 DynamoDB 4개 테이블 생성

생성 리소스:
- S3 버킷: `ku-swt-production-gpx-<account_id>-ap-northeast-2-an` (계정-리전 네임스페이스 `account-regional`, 전역 충돌 없음, `DevDeveloper` Explicit Deny `ku-swt-production-*`와 일치)
  - 퍼블릭 액세스 전체 차단, 버전 관리 활성화, SSE-S3(`AES256`), 90일 경과 이전 버전 및 7일 경과 미완료 멀티파트 정리
- DynamoDB 4개 테이블 (`PAY_PER_REQUEST`, PITR·삭제 보호·암호화 활성화):
  - `USER_TABLE` (`user_id`, `sort_key`, GSI: `EmailIndex`)
  - `AUTH_DATA_TABLE` (`user_id`, `sort_key`, GSI: `TokenHashIndex`, `auth_email_index` — `#69` 폐기 전까지 안전망으로 이관)
  - `COURSE_DATA_TABLE` (`course_id`)
  - `USER_COURSE_TABLE` (`user_id`, `sort_key`, GSI: `usercourse_saved_at_index`, `usercourse_updated_at_index`)

```bash
cd infra/terraform/prod-data
cp terraform.tfvars.example terraform.tfvars
terraform init
terraform plan
terraform apply
```

---

## 4. 데이터 이관 및 정합성 대조

기존 계정 읽기 프로파일(`ku-swt-for-agent`)과 신규 멤버 계정 프로파일(`ku-swt-prod-admin`)을 사용한다.

### 4-1. S3 GPX 복사 및 오브젝트 대조

```bash
chmod +x infra/terraform/prod-data/scripts/migrate-s3-gpx.sh
TARGET_GPX_BUCKET=$(cd infra/terraform/prod-data && terraform output -raw gpx_bucket_name)

# 1) Dry-run (원본 오브젝트 건수·총 크기 확인, 쓰기 없음)
./infra/terraform/prod-data/scripts/migrate-s3-gpx.sh \
  --source-profile ku-swt-for-agent \
  --target-profile ku-swt-prod-admin \
  --target-bucket "$TARGET_GPX_BUCKET" \
  --dry-run

# 2) 실제 복사 + 자동 검증 (로컬 임시 디렉터리 경유)
./infra/terraform/prod-data/scripts/migrate-s3-gpx.sh \
  --source-profile ku-swt-for-agent \
  --target-profile ku-swt-prod-admin \
  --target-bucket "$TARGET_GPX_BUCKET" \
  --execute

# 3) 필요 시 검증만 재실행 (쓰기 없음)
./infra/terraform/prod-data/scripts/migrate-s3-gpx.sh \
  --source-profile ku-swt-for-agent \
  --target-profile ku-swt-prod-admin \
  --target-bucket "$TARGET_GPX_BUCKET" \
  --verify-only
```

### 4-2. DynamoDB 4개 테이블 복제 및 정합성 대조

```bash
# 1) Dry-run (원본 스캔 건수 및 배치 수 확인, 쓰기 없음)
node infra/terraform/prod-data/scripts/migrate-dynamodb.mjs \
  --source-profile ku-swt-for-agent \
  --target-profile ku-swt-prod-admin \
  --dry-run

# 2) 실제 복제 + 자동 정합성 대조 (건수·기본 키·전체 속성 JSON 비교)
node infra/terraform/prod-data/scripts/migrate-dynamodb.mjs \
  --source-profile ku-swt-for-agent \
  --target-profile ku-swt-prod-admin \
  --execute

# 3) 필요 시 정합성 대조만 재실행 (쓰기 없음)
node infra/terraform/prod-data/scripts/migrate-dynamodb.mjs \
  --source-profile ku-swt-for-agent \
  --target-profile ku-swt-prod-admin \
  --verify-only
```

---

## 5. 확정 방침 및 후속 단계(`#54`, `#69`, `#83`~`#87` 연계)

1. **Cognito User Pool 이전 방침 (확정)**:
   - AWS Cognito는 비밀번호 해시 내보내기를 지원하지 않으므로, `ku-swt` 멤버 계정에 신규 Cognito User Pool을 생성하고 기존 계정은 초기화 후 재가입하는 방식으로 전환한다. (`#69`에서 `USER_TABLE` 레거시 프로필·걷기 누적값 및 `AUTH_DATA_TABLE` 폐기 정리)
2. **도메인 만료에 따른 배포 주의사항**:
   - `ku-smartwalkingtour.site` 도메인이 만료된 동안에는 `foundation/`의 `enable_domain_resources = false`를 유지한다.
   - `sst.config.ts`의 Cognito `emailConfiguration`이 `DEVELOPER` 모드(`ku-smartwalkingtour.site` SES 도메인)로 고정되어 있으므로, 도메인 갱신·신규 확정 전 `ku-swt`에 SST를 배포할 경우 `#54`/CD 작업 시 이메일 발신 설정(`COGNITO_DEFAULT` 임시 전환 등)을 함께 조정해야 한다.
   - 도메인 갱신 또는 신규 도메인 확정 후 [`../foundation/README.md`](../foundation/README.md) 절차에 따라 ACM(`ap-northeast-2`, `us-east-1`), SES 도메인·DKIM 검증, SES Production Access 신청을 진행한다.
3. **`production` 배포 및 Cutover**:
   - 선행 이슈 `#54`(stage별 테이블·버킷명 주입) 및 `#83`~`#87`(OIDC·CD 파이프라인) 완료 후 `ku-swt` 멤버 계정에 `production`을 배포하고 API·인증·데이터를 검증한다.
   - 도메인 확보 시 API 커스텀 도메인 DNS Cutover 후 CloudWatch 로그·알람을 모니터링한다.
4. **권한 축소 및 구 리소스 정리 (Cutover 안정화 이후)**:
   - `infra/terraform/org/terraform.tfvars`에서 운영 담당 1명만 `is_prod_admin = true`로 축소하고 `terraform apply`를 실행한다.
   - Management 계정의 임시 IAM 사용자(`ku-swt-for-agent`)·고객 관리형 정책·로컬 `policy.json`을 삭제한다.
   - 안정화 기간 확인 후 기존 Management 계정의 구 `ku-swt` 리소스를 백업 후 정리한다.
