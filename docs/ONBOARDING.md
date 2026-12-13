# KU Smart Walking Tour 백엔드 온보딩

## 1. 로컬 개발 환경과 AWS SSO (#95)

CI와 같은 Node.js 20.x와 Yarn Classic(1.x)을 설치한다. SST Live 개발을 하려면 AWS CLI v2도 설치한다. 저장소 루트에서 Git 훅과 의존성을 설정한다. Jest는 AWS 자격 증명이나 `.env` 없이 실행할 수 있다. [AWS CLI 설치](https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html)

```bash
git config core.hooksPath .githooks
yarn install --frozen-lockfile
yarn test --ci
```

`yarn install`이 끝나면 `postinstall`이 `node_modules/data-access`를 `layers/data-access/nodejs`에 연결한다. Windows에서는 관리자 권한 없이 junction으로 만든다. Jest와 `sst dev`는 이 링크로 `data-access/...`를 찾으므로, 링크가 없으면 `sst dev`에서 Store를 쓰는 경로(예: `POST /auth/register`)가 모듈을 찾지 못해 500을 돌려준다. 아래 명령이 `True`인지 확인하고, `False`이거나 링크 대신 복사본 폴더가 있으면 저장소 루트에서 `node scripts/link-local-modules.js`를 실행해 다시 만든다. 기존 링크나 복사본은 이 스크립트가 교체하므로 `Remove-Item -Recurse`로 직접 지우지 않는다. [링크 스크립트](../scripts/link-local-modules.js) · [#141](https://github.com/KU-smartwalkingtour/serverless-api/issues/141)

```powershell
Test-Path node_modules\data-access\ports\index.js
```

### AI 에이전트와 함께 온보딩하기

AI 에이전트는 팀원이 사용하는 셸에 맞춰 아래 단계를 순서대로 안내한다. 로컬 도구·의존성·테스트를 확인하고, 팀원이 직접 실행하는 단계는 결과를 받아 다음 단계로 이어 간다. 비밀값과 AWS 작업은 팀원이 로컬에서 처리한다. [팀 작업 규칙](../AGENTS.md)

온보딩에 필요한 민감정보는 팀 Notion에 업로드되어 있다. 팀원에게 필요한 값을 팀 Notion에서 직접 확인하도록 안내한다.

1. **숨김 파일 설정.** 팀원에게 저장소 루트의 숨김 파일 `.env`를 직접 열거나 생성하도록 안내한다. `AWS_ACCOUNT_ID`에는 비공개로 받은 `ku-swt` 멤버 계정 ID를 입력한다. 확인할 기능에 필요한 개발용 값은 `KMA_API_KEY`, `AIRKOREA_API_KEY`, `DURUNUBI_SERVICE_KEY`, `SEOUL_TRAIL_API_KEY`, `NMC_HOSPITAL_KEY`에 입력한다. `NMC_HOSPITAL_ENDPOINT`는 기본값을 바꿔야 할 때 설정한다. SSO에 사용할 `.env`에는 `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_SESSION_TOKEN` 항목을 넣지 않는다. 에이전트는 변수 이름을 `.env.example`에서 확인하며, 팀원에게 `.env`의 내용이나 값을 채팅에 붙여 넣으라고 요청하지 않는다. [환경변수 예제](../.env.example)
2. **SSO 설정 확인.** 아래 **팀원 계정으로 처음 로그인하기** 절의 명령을 안내한다. 팀원이 설정 스크립트의 프롬프트에 SSO Start URL과 계정 ID를 입력하고, 브라우저에서 본인 계정으로 로그인한다. 스크립트가 AWS 설정 파일에 프로파일을 등록한다. 팀원에게 `ku-swt-dev`가 올바른 멤버 계정의 `DevDeveloper` 역할로 동작하는지만 확인받는다.
3. **개인 스테이지와 테스트 데이터 준비.** 팀원이 본인 스테이지에서 `sst dev`를 실행하도록 안내한다. SST 출력이 표시되면 Live 세션을 켜 둔 채 본인의 코스 테이블과 GPX 버킷을 확인하게 한다. **개인 스테이지에 코스·GPX·테스트 계정 준비** 절에 따라 `--dry-run` 확인, `--execute` 실행, `POST /auth/register` 회원가입과 `POST /auth/login` 로그인까지 안내한다. 이미 코스·GPX와 테스트 계정이 준비된 경우 같은 스테이지의 것을 재사용한다.
4. **진행 상황 보고.** 로컬 테스트, SSO, 개인 스테이지, 코스·GPX, 테스트 계정 로그인의 상태를 단계별로 알려준다. 직접 확인한 결과와 팀원이 확인해 준 결과를 구분한다. 끝나지 않은 단계가 있으면 멈춘 이유와 팀원이 실행할 다음 명령을 알려준다. 계정 ID, SSO URL, 이메일, 비밀번호, 토큰, 개인 API URL은 보고에 넣지 않는다.

### 팀원 계정으로 처음 로그인하기

팀원은 AWS IAM Identity Center에 등록된 본인 사용자로 로그인하고, 프로젝트 전용 `ku-swt` AWS 멤버 계정의 임시 자격 증명을 사용한다. 계정과 권한은 팀 관리자가 할당한다. [계정·권한 구성 PR #89](https://github.com/KU-smartwalkingtour/serverless-api/pull/89) · [온보딩 이슈 #95](https://github.com/KU-smartwalkingtour/serverless-api/issues/95)

1. 팀 내부 비공개 채널에서 SSO Start URL, `ku-swt` 멤버 계정 ID, 본인 SSO 아이디와 초기 비밀번호를 받는다.
2. 저장소 루트에서 아래 명령을 실행한다. 이 명령은 macOS, Windows PowerShell·CMD에서 공통으로 사용한다. 프롬프트에 Start URL과 계정 ID를 입력한다.

   ```bash
   node infra/terraform/org/scripts/setup-sso-profiles.mjs --without-admin
   ```

3. 브라우저가 열리면 본인 SSO 아이디와 비밀번호로 로그인한다. 초기 비밀번호 변경이나 MFA 등록을 요청받으면 브라우저 안내에 따른다. 스크립트는 기본적으로 `~/.aws/config`(Windows는 `%USERPROFILE%\.aws\config`)에 팀 프로파일을 등록하고 공통 세션 `ku-swt-sso`로 로그인한다. 다른 프로젝트의 프로파일은 보존한다. [설정 스크립트](../infra/terraform/org/scripts/setup-sso-profiles.mjs) · [SSO 온보딩 도구 PR #94](https://github.com/KU-smartwalkingtour/serverless-api/pull/94)
4. 터미널에서 아래 명령을 실행하고 결과의 `Account`가 전달받은 멤버 계정인지, `Arn`의 역할이 `DevDeveloper`인지 확인한다. #95에서 팀원별로 프로파일 등록과 로그인 완료를 확인한다. [AWS CLI SSO 안내](https://docs.aws.amazon.com/cli/latest/userguide/cli-configure-sso.html)

   ```bash
   aws sts get-caller-identity --profile ku-swt-dev
   ```

| 프로파일 | 용도 |
| --- | --- |
| `ku-swt-dev` | `DevDeveloper` 권한으로 개인 스테이지 개발 |
| `ku-swt-prod-ro` | `ProdReadOnly`를 할당받은 팀원의 운영 로그·메트릭·설정 조회 |
| `ku-swt-prod-admin` | `ProdInfraAdmin`을 별도 할당받은 인프라 담당자용 |

웹 콘솔이 필요하면 같은 SSO 포털에 로그인해 `ku-swt` 계정의 할당된 역할에서 **Management console**을 연다. 터미널 세션이 만료되면 `aws sso login --profile ku-swt-dev`로 다시 로그인한다. 계정이나 역할이 표시되지 않으면 팀 관리자에게 할당을 확인한다. [AWS SSO 권한 안내](https://docs.aws.amazon.com/singlesignon/latest/userguide/howtogetcredentials.html) · [팀 권한 정의](../infra/terraform/org/sso.tf)

### 개인 스테이지에서 SST Live 개발

1. 아래의 `dev-myname`을 본인만 사용하는 스테이지 이름으로 바꾼다. `yarn dev`는 `sst dev --stage dev`를 실행해 공유 dev의 Lambda 호출을 로컬로 연결하므로 사용하지 않는다. 항상 `npx sst dev --stage <본인이름>`으로 개인 스테이지를 지정한다. [SST Live 안내](https://sst.dev/docs/live/) · [패키지 스크립트](../package.json)
2. 로컬 `.env`에 멤버 계정의 `AWS_ACCOUNT_ID`와 확인할 기능에 필요한 개발용 외부 API 설정을 준비한다. 변수 이름은 `.env.example`에서 확인한다. SSO를 쓰는 셸과 `.env`에는 `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_SESSION_TOKEN`을 설정하지 않는다. [환경변수 예제](../.env.example) · [SST 설정](../sst.config.ts) · [SST 자격 증명 우선순위](https://sst.dev/docs/iam-credentials/)
3. SSO 로그인과 계정 확인을 마친 뒤, 작업 브랜치의 저장소 루트에서 실행한다.

   macOS·Linux (zsh·bash)

   ```bash
   AWS_PROFILE=ku-swt-dev npx sst dev --stage dev-myname
   ```

   Windows PowerShell

   ```powershell
   $env:AWS_PROFILE = 'ku-swt-dev'
   npx sst dev --stage dev-myname
   ```

   Windows CMD

   ```bat
   set "AWS_PROFILE=ku-swt-dev"
   npx sst dev --stage dev-myname
   ```

   Windows에서 SST 출력에 `'node' is not recognized as an internal or external command`가 반복되고, API의 모든 경로(`/health` 포함)가 `{"message":"Internal Server Error"}`를 돌려줄 수 있다. 같은 출력에 `'DOSKEY' is not recognized`가 함께 보이기도 한다. 이 증상은 셸에서 `node -v`가 정상이어도 생긴다. `sst dev`가 함수를 로컬에서 실행하려고 띄운 프로세스에 PATH가 넘어가지 않은 것으로 보인다. 이때는 `Ctrl+C`로 종료하고 저장소의 SST CLI를 직접 실행한 뒤 `/health`가 응답하는지 확인한다. 이 증상은 `yarn sst dev`로 실행했을 때 확인됐고, `npx sst dev`에서도 생기는지는 아직 확인되지 않았다. [#137](https://github.com/KU-smartwalkingtour/serverless-api/issues/137)

   ```powershell
   .\node_modules\.bin\sst.cmd dev --stage dev-myname
   ```

   CMD에서는 `node_modules\.bin\sst.cmd dev --stage dev-myname`을 실행한다.

4. 최초 실행에서는 SST가 개인 스테이지의 DynamoDB 테이블 5개, S3 GPX 버킷, Cognito User Pool과 App Client, API Gateway, Live 연결용 Lambda를 생성하므로 초기 대기 시간이 걸린다. 준비가 끝나면 SST 출력의 `api`, `tables.courseData`, `gpxBucket`을 확인한다. [SST 설정](../sst.config.ts) · [SST Live 안내](https://sst.dev/docs/live/)
5. `Ctrl+C`로 종료하면 로컬 연결이 끊기고 AWS 리소스와 데이터는 남는다. 같은 계정에서 같은 `--stage`로 다시 실행하면 기존 리소스와 데이터를 재사용한다. 개인 스테이지 전체를 정리할 때는 SSO 개발 프로파일을 선택한 셸에서 `npx sst remove --stage dev-myname`을 명시적으로 실행한다. 이 명령은 개인 스테이지에 저장한 코스, GPX, 테스트 계정도 삭제하므로 실행 전에 본인 스테이지 이름을 확인한다. [SST remove 안내](https://sst.dev/docs/reference/cli/#remove)

### 개인 스테이지에 코스·GPX·테스트 계정 준비

새 개인 스테이지는 코스 0건, GPX 객체 0개, Cognito 사용자 0명으로 시작한다. SST Live를 실행한 상태에서 새 터미널을 열고, 저장소 루트에서 코스와 GPX를 처음 한 번만 시드한다. 삭제 후 다시 만들기 전까지 같은 스테이지에서 재사용할 수 있다. [픽스처 스크립트](../scripts/seed-dev-fixtures.js) · [PR #109](https://github.com/KU-smartwalkingtour/serverless-api/pull/109)

1. `dev-myname`을 본인 스테이지 이름으로 바꾸고, 테이블 이름은 `ku-swt-<본인이름>-COURSE_DATA_TABLE` 형식으로 맞춘다. `REPLACE_WITH_GPX_BUCKET`에는 SST 출력의 `gpxBucket` 값을 넣는다.
2. `--dry-run`을 실행해 출력된 두 코스와 두 GPX 경로가 모두 본인 스테이지인지 확인한다. 확인 후 같은 대상으로 `--execute`를 한 번 실행한다.

   macOS·Linux (zsh·bash)

   ```bash
   export AWS_PROFILE=ku-swt-dev
   GPX_BUCKET='REPLACE_WITH_GPX_BUCKET'
   node scripts/seed-dev-fixtures.js --stage dev-myname --course-table ku-swt-dev-myname-COURSE_DATA_TABLE --gpx-bucket "$GPX_BUCKET" --dry-run
   ```

   출력 확인 후 같은 터미널에서 실행한다.

   ```bash
   node scripts/seed-dev-fixtures.js --stage dev-myname --course-table ku-swt-dev-myname-COURSE_DATA_TABLE --gpx-bucket "$GPX_BUCKET" --execute
   ```

   Windows PowerShell

   ```powershell
   $env:AWS_PROFILE = 'ku-swt-dev'
   $gpxBucket = 'REPLACE_WITH_GPX_BUCKET'
   node scripts/seed-dev-fixtures.js --stage dev-myname --course-table ku-swt-dev-myname-COURSE_DATA_TABLE --gpx-bucket $gpxBucket --dry-run
   ```

   출력 확인 후 같은 터미널에서 실행한다.

   ```powershell
   node scripts/seed-dev-fixtures.js --stage dev-myname --course-table ku-swt-dev-myname-COURSE_DATA_TABLE --gpx-bucket $gpxBucket --execute
   ```

   Windows CMD

   ```bat
   set "AWS_PROFILE=ku-swt-dev"
   set "GPX_BUCKET=REPLACE_WITH_GPX_BUCKET"
   node scripts/seed-dev-fixtures.js --stage dev-myname --course-table ku-swt-dev-myname-COURSE_DATA_TABLE --gpx-bucket "%GPX_BUCKET%" --dry-run
   ```

   출력 확인 후 같은 터미널에서 실행한다.

   ```bat
   node scripts/seed-dev-fixtures.js --stage dev-myname --course-table ku-swt-dev-myname-COURSE_DATA_TABLE --gpx-bucket "%GPX_BUCKET%" --execute
   ```

   스크립트는 대소문자 구분 없이 `prod`와 정확히 일치하거나 `production`이 포함된 스테이지, `production`이 포함된 테이블·버킷, 레거시 GPX 버킷 이름이 들어간 버킷을 거부한다. 대상 이름은 `ku-swt-<stage>-`로 시작해야 한다. S3 버킷 접두어에는 소문자로 변환한 스테이지 이름을 쓴다. `--dry-run`은 대상과 경로를 출력하고, `--execute`는 각 GPX를 S3에 올린 뒤 해당 코스를 DynamoDB에 저장한다. [입력 검증 테스트](../tests/infra/stage-isolation.test.js)
3. 개인 API의 `/api-docs`에서 `POST /auth/register`로 테스트 계정을 만들고 `POST /auth/login`을 호출한다. 회원가입에는 테스트용 `email`과 `password`를 입력한다. User Pool의 `autoVerifiedAttributes`는 비어 있고 회원가입 핸들러가 사용자를 확인 처리하고 이메일을 검증됨으로 표시하므로, 확인 처리가 성공하면 이메일 코드 없이 바로 로그인할 수 있다. 같은 스테이지를 다시 실행할 때도 이 계정을 사용한다. [SST 설정](../sst.config.ts) · [인증 서비스](../src/services/authService.js)
4. `POST /auth/forgot-password/send`는 Cognito를 통해 SES로 재설정 코드를 보낸다. SES Sandbox가 해제되기 전에는 해당 리전에서 SES로 검증된 수신 주소나 도메인으로 테스트한다. Cognito 가입 확인과 SES의 수신자 검증은 별도로 적용된다. [SES Sandbox 제한](https://docs.aws.amazon.com/ses/latest/dg/request-production-access.html) · [SES 전환 이슈 #93](https://github.com/KU-smartwalkingtour/serverless-api/issues/93)

## 2. PR 검토와 병합

1. 열린 PR의 대상 브랜치가 `master`인지 확인하고 **Files changed**에서 변경 내용을 검토한다. [팀 작업 규칙](../AGENTS.md)
2. **Checks**에서 `pr-check`와 `CI / test`의 결과를 확인한다. 실패나 보호 파일 경고가 있으면 해당 검사 로그를 확인한다. `PR SST Diff`의 작업 요약이나 PR 댓글에서 공유 dev 기준 인프라 변경과 경고를 확인한다. 포크 PR은 diff를 생략한다. [PR 검사](../.github/workflows/pr-check.yml) · [테스트](../.github/workflows/ci.yml) · [SST Diff](../.github/workflows/pr-diff.yml)
3. 리뷰와 필수 검사가 완료되면 병합 권한이 있는 팀원이 GitHub에서 PR을 `master`에 병합한다. 병합 커밋의 공유 dev 배포 실행은 **Actions** 탭에서 확인한다. [GitHub PR 병합 안내](https://docs.github.com/en/pull-requests/how-tos/merge-and-close-pull-requests/merging-a-pull-request)

## 3. 스테이지와 배포

| 리소스 | `production` | 팀 공유 `dev` | 개인 `sst dev --stage <본인이름>` |
| --- | --- | --- | --- |
| DynamoDB 기본 테이블 4개 | Terraform 관리 `USER_TABLE`, `AUTH_DATA_TABLE`, `COURSE_DATA_TABLE`, `USER_COURSE_TABLE`을 참조 | SST가 같은 4개 이름에 `ku-swt-dev-` 접두어를 붙여 생성 | SST가 같은 4개 이름에 `ku-swt-<본인이름>-` 접두어를 붙여 생성 |
| DynamoDB SafetyCache | SST가 `ku-swt-production-SAFETY_CACHE` 생성 | SST가 `ku-swt-dev-SAFETY_CACHE` 생성 | SST가 `ku-swt-<본인이름>-SAFETY_CACHE` 생성 |
| S3 GPX 버킷 | `GPX_BUCKET_NAME` 또는 설정의 기본 이름에 해당하는 기존 운영 버킷을 참조 | SST가 공유 dev 버킷 생성 | SST가 개인 스테이지 버킷 생성. 이름은 출력의 `gpxBucket`으로 확인 |
| Cognito | production 전용 User Pool과 App Client | 공유 dev 전용 User Pool과 App Client | 개인 스테이지 전용 User Pool과 App Client |
| SES 발신 도메인 | Cognito가 멤버 계정의 기존 프로젝트 SES 도메인 Identity를 ARN으로 참조 | production과 동일한 SES Identity 참조 | production과 동일한 SES Identity 참조. `AWS_ACCOUNT_ID`는 로컬 설정에서 읽음 |
| 초기 데이터 | 기존 운영 테이블과 GPX 데이터를 재사용. 운영 Cognito 사용자는 별도 User Pool에서 관리 | 처음 만들면 코스·GPX·사용자는 비어 있음. 이후 팀에서 추가한 테스트 데이터를 재사용 | 처음 만들면 코스·GPX·사용자는 0건. 개인 픽스처와 테스트 계정을 준비해 재사용 |

SafetyCache는 모든 스테이지에서 비어 있는 상태로 생성되며 날씨·의료 요청을 처리하면서 채워진다. SST는 각 스테이지의 데이터 리소스를 Lambda 환경변수와 IAM에 연결한다. 공유 `dev`와 `production`의 배포는 GitHub Actions가 환경별 OIDC 역할로 실행한다. [SST 설정](../sst.config.ts) · [스테이지 격리 PR #101](https://github.com/KU-smartwalkingtour/serverless-api/pull/101) · [운영 SafetyCache PR #108](https://github.com/KU-smartwalkingtour/serverless-api/pull/108)

### 공유 dev 자동 배포

`master`에 병합되면 **Deploy Serverless API**가 시작된다. `test`가 병합 커밋에서 **CI**를 다시 실행하고, 통과하면 `deploy-dev`가 같은 커밋으로 `npx sst deploy --stage dev`와 읽기 스모크를 실행한다. **Actions**에서 병합 커밋의 실행을 열고 `test`와 `deploy-dev` 결과를 확인한다. dev 배포와 스모크가 모두 통과해야 운영 배포가 승인 대기 상태로 넘어간다. [배포 워크플로](../.github/workflows/deploy.yml) · [dev 자동 배포 PR #102](https://github.com/KU-smartwalkingtour/serverless-api/pull/102)

공유 dev 배포 워크플로에는 자동 시드 단계가 없다. 개인 개발에 필요한 코스와 GPX는 위의 개인 스테이지 절차로 준비한다. [배포 워크플로](../.github/workflows/deploy.yml)

### production 승인과 배포

`deploy-dev`가 성공하면 `deploy-production`은 GitHub의 `production` Environment에서 Required reviewers 중 한 명의 승인을 기다린다. 승인 후 Actions가 같은 커밋에 대해 `npx sst deploy --stage production`을 실행한다. 이어서 토큰과 `--write` 없이 읽기 전용 스모크를 실행해 공개 상태·문서 경로의 `2xx`와 보호 경로의 `401`을 확인한다. [운영 배포 PR #104](https://github.com/KU-smartwalkingtour/serverless-api/pull/104) · [운영 런북](operations/ROLLBACK.md)

1. 지정된 승인자는 같은 Actions 실행의 승인 대기 알림에서 **Review deployments**를 누른다.
2. `production`을 선택하고 **Approve and deploy**를 누른다. [GitHub 배포 승인 안내](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/review-deployments)
3. `deploy-production` 완료 후 실행 요약에서 대상 커밋과 **Deploy**, **Smoke** 결과를 확인한다.

### 장애 시 롤백

배포 실패 또는 운영 장애가 발생하면 최신 `master`에서 원인 커밋을 되돌리는 PR을 만든다. 원인이 병합 커밋이면 `git revert -m 1 <merge-commit-sha>`로 첫 번째 부모를 기준으로 되돌린다. 리뷰 후 병합하고, CI와 dev 배포·스모크 성공을 확인한 뒤 같은 실행의 production 배포를 승인한다. 운영 데이터 복구가 필요하면 DynamoDB PITR·S3 Versioning과 정합성 확인 절차를 따른다. [운영 배포와 롤백](operations/ROLLBACK.md)

## 4. 안전·보안 수칙

- Jest는 AWS 없이 실행한다. Live 개발이 필요한 팀원은 본인의 SSO 프로파일과 개인 스테이지를 사용한다. 로컬에서 공유 dev나 production을 배포하거나 삭제하지 않는다.
- 팀원 온보딩의 픽스처 시드는 본인 스테이지에서 수행한다. Terraform 적용, 공유 스테이지 시드, 운영 데이터 작업, 데이터 수집은 담당자에게 맡긴다.
- 공개 저장소에 AWS 계정 ID, API 키, 토큰, 이메일, SSO URL, 실제 배포 URL, `.env`, Terraform 상태 파일(`*.tfstate*`)을 남기지 않는다. 커밋뿐 아니라 이슈, PR, 공개 로그 및 첨부 파일에도 같은 기준을 적용한다.
- `master` 직접 push, 강제 push, 훅을 우회하는 `--no-verify`를 사용하지 않는다. [팀 작업 규칙](../AGENTS.md)

## 5. 자주 쓰는 명령

| 목적 | 명령과 실행 조건 |
| --- | --- |
| 전체 로컬 테스트 | `yarn test --ci` |
| 모킹된 스모크 테스트 | `yarn test --runInBand tests/smoke/smoke.test.js` |
| SST 설정 타입 검사 | `yarn tsc --noEmit`. 로컬에 생성된 SST 타입(`.sst/platform/config.d.ts`)을 사용한다. `package.json`에 `typecheck` 스크립트가 없으며 CI의 타입 검사 단계는 주석 처리되어 있다. [TypeScript 설정](../tsconfig.json) |
| 배포된 dev의 읽기 스모크 | 승인된 dev URL을 `SMOKE_BASE_URL`로 설정한 환경에서 `node tests/smoke/smoke.js`. 실제 HTTP 요청을 보내므로 실행 대상을 확인한다. 운영 스모크는 배포 워크플로에서 확인한다. |

스모크는 기준 URL을 첫 번째 인자로도 받는다. `SMOKE_TOKEN` 없이 실행하면 인증 경로에서 `401`을 기대한다. `--write`는 dev 자동 배포에서도 사용하지 않는다. [스모크 스크립트](../tests/smoke/smoke.js)
