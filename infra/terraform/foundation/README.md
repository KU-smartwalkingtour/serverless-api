# `ku-swt` 멤버 계정 공통 기반 (`foundation`)

`ku-swt` 멤버 계정의 공통 기반 리소스를 관리한다. 운영 데이터(DynamoDB·S3)는 변경 영향 범위를 분리하기 위해 [`../prod-data/`](../prod-data/)에서 별도 State로 관리한다.

## 관리 리소스

- **AWS Budgets (`budgets.tf`)**: 월 비용 상한(기본 `$10`), 실적 50%·80%·100% 및 예측 100% 이메일 알림
- **Route 53 호스팅 존 (`dns.tf`)**: `domain_name` 퍼블릭 호스팅 존 및 네임서버(`route53_name_servers`) 출력 — `create_route53_zone = true`일 때 생성
- **ACM 인증서 (`certificate.tf`)**: `ap-northeast-2`(API Gateway 리전 도메인용) 인증서 — `enable_domain_resources = true`일 때 생성
- **SES 도메인 (`ses.tf`)**: 발신 도메인 자격 증명 및 DKIM 3개 토큰 — `enable_domain_resources = true`일 때 생성
- **GitHub Actions OIDC (`github_oidc.tf`)**: OIDC Provider(`token.actions.githubusercontent.com`) 및 배포·diff용 IAM Role 3개(`dev` 배포, PR `dev diff` 읽기 전용, `production` 배포) — `enable_github_oidc = true`일 때 생성

## 실행 순서 (사람 실행)

1. `ku-swt` 멤버 계정 관리자 SSO 프로파일로 로그인한다.

```bash
aws sso login --profile ku-swt-prod-admin
```

2. `terraform.tfvars.example`을 `terraform.tfvars`로 복사하고 `budget_alert_emails` 등 실제 값을 기입한다(`*.tfvars`와 `*.tfstate`는 gitignored).

3. 1단계 적용(AWS Budgets 및 GitHub Actions OIDC, `enable_domain_resources = false`):

```bash
cd infra/terraform/foundation
terraform init
terraform plan
terraform apply
```

4. `terraform apply` 완료 후 출력된 Role ARN을 GitHub Secrets(`#84`)에 등록한다.
   - `github_actions_dev_deploy_role_arn` → `dev` Environment Secret `AWS_DEPLOY_ROLE_ARN`
   - `github_actions_prod_deploy_role_arn` → `production` Environment Secret `AWS_DEPLOY_ROLE_ARN`
   - `github_actions_dev_diff_role_arn` → Repository Secret `AWS_DIFF_ROLE_ARN`

## 도메인 갱신·확정 후 ACM/SES 활성화

1. `terraform.tfvars`에서 `enable_domain_resources = true`와 확정된 `domain_name`을 설정하고 `terraform apply`를 실행한다.
2. `manage_route53_records = false`인 경우 `terraform output acm_dns_validation_records`와 `terraform output ses_dns_verification_records`에 출력된 CNAME·TXT 레코드를 DNS 제공자(또는 Management 계정 Route 53)에 등록한다.
3. 신규 AWS 계정의 SES는 Sandbox 상태로 시작하므로, 실제 사용자에게 가입·비밀번호 재설정 메일을 보내려면 AWS 콘솔 **SES (`ap-northeast-2`) → Account dashboard → Request production access**를 신청한다.
4. 도메인 활성화 전에는 `sst.config.ts`의 Cognito `emailConfiguration.emailSendingAccount = "DEVELOPER"` 설정이 미검증 SES 도메인을 참조하므로, 도메인 확정 전 `ku-swt`에 SST를 배포할 경우 별도 처리(`COGNITO_DEFAULT` 임시 전환 등)가 필요하다.
