# AWS Organizations 및 IAM Identity Center(SSO) 구성

기존 계정을 Management 계정(타 프로젝트 격리 유지)으로 두고, `ku-swt` 전용 멤버 계정 1개와 가드레일 SCP, 팀원용 SSO 권한 구조를 Terraform으로 관리한다.

## 적용 전 확인 사항

1. **실행 주체**: AWS 쓰기 작업이므로 사람이 Management 계정 프로파일(`ku-swt-for-agent` 등)로 직접 실행한다.
2. **변수 파일 준비**: `terraform.tfvars.example`을 `terraform.tfvars`로 복사해 실제 이메일·팀원 정보를 채운다(`*.tfvars`와 `*.tfstate`는 gitignored).
3. **임시 IAM 정책 참고**: Terraform이 Organizations·SSO 리소스의 태그 및 상태를 조회할 때 아래 읽기/태그 권한이 추가로 필요할 수 있다.
   - `organizations:ListTagsForResource`, `organizations:TagResource`, `organizations:UntagResource`, `organizations:ListParents`, `organizations:ListChildren`, `organizations:ListTargetsForPolicy`
   - `sso:ListTagsForResource`, `sso:TagResource`, `sso:UntagResource`, `sso:ListAccountsForProvisionedPermissionSet`, `sso:ListCustomerManagedPolicyReferencesInPermissionSet`, `identitystore:DescribeGroupMembership`, `identitystore:GetGroupMembershipId`

## 실행 순서

IAM Identity Center 인스턴스 최초 활성화는 Terraform AWS Provider 리소스가 없으므로 2단계로 나눠 적용한다.

### 1차 적용: Organization, `ku-swt` 멤버 계정, SCP

`terraform.tfvars`에서 `enable_sso = false`인 상태로 실행한다.

```bash
cd infra/terraform/org
terraform init
terraform plan
terraform apply
```

적용 완료 후:
- 출력된 `ku_swt_member_account_id`를 확인하고, 임시 IAM 정책의 `AssumeNewMemberAccountRole` 리소스를 해당 계정 ID로 고정한다.
- `~/.aws/config`에 `ku-swt-member` 프로파일(`source_profile = ku-swt-for-agent`, `role_arn = <ku_swt_member_assume_role_arn>`)을 추가해 새 계정 진입을 확인한다.

### 수동 1회: IAM Identity Center 인스턴스 활성화 및 MFA 설정

Management 계정 콘솔(`ap-northeast-2` 리전)에서 **IAM Identity Center → Enable → Enable with AWS Organizations**로 Organization 인스턴스를 활성화한다. (Management 계정의 Organization 인스턴스 생성은 CLI `sso-admin create-instance`가 지원되지 않는다.)

활성화 확인:

```bash
aws sso-admin list-instances --region ap-northeast-2 --profile ku-swt-for-agent
```

권장 보안 설정으로 콘솔 **Settings → Authentication**에서 MFA 정책을 설정한다(미등록 사용자 차단이 아닌 로그인 시 등록 요구 옵션 권장).

### 2차 적용: SSO 그룹, 사용자, Permission Set, 멤버 계정 할당

`terraform.tfvars`에서 `enable_sso = true`로 바꾸고 실행한다.

```bash
terraform plan
terraform apply
```

모든 권한 할당은 `ku-swt` 멤버 계정에만 적용되며 Management 계정에는 할당되지 않는다. (`ProdInfraAdmin` 2시간, `ProdReadOnly` 4시간, `DevDeveloper` 8시간 세션)

Terraform으로 생성된 사용자는 초기 비밀번호가 없으므로, IAM Identity Center 콘솔 → **Users**에서 각 사용자에 대해 **Reset password → 일회용 암호 생성** 또는 **재설정 이메일 발송**으로 초기 비밀번호를 설정한다.

## 팀원 로컬 로그인 설정 및 경계 검증

크로스플랫폼(macOS·Windows·Linux) 온보딩 스크립트로 `~/.aws/config`에 공통 `sso-session`(`ku-swt-sso`)과 프로파일 3개(`ku-swt-dev`, `ku-swt-prod-ro`, `ku-swt-prod-admin`)를 한 번에 등록하고 로그인한다. (일반 팀원은 `--without-admin` 옵션 사용)

```bash
node ./scripts/setup-sso-profiles.mjs
# macOS/Linux에서는 ./scripts/setup-sso-profiles.sh 래퍼도 동일하게 동작
# 필요 시 권한 경계 검증
./scripts/verify-sso-boundaries.sh --profile ku-swt-dev
```

## 작업 완료 후 정리

- 기존 계정의 `prod` 데이터 이관과 `production` 안정화가 완료되면 `terraform.tfvars`에서 운영 담당 1명만 `is_prod_admin = true`로 축소해 `terraform apply`를 실행한다.
- Management 계정의 임시 IAM 사용자와 고객 관리형 정책·로컬 `policy.json`을 삭제한다.
