# AGENTS.md

사람과 AI 도구(Claude Code, Codex 등)가 이 저장소에서 작업할 때 따르는 팀 공통 규칙이다. `CLAUDE.md`는 이 파일을 불러온다. 이 파일과 `.claude/`, `.githooks/`, `.github/`는 하네스 변경 PR로만 바꾼다.

## 1. 지금 이 저장소에서 하는 일

KU Smart Walking Tour 백엔드(AWS 서버리스)를 TO-BE 아키텍처로 리팩터링한다. 기준 커밋(AS-IS)은 `7aed617`이다.

| 무엇 | 어디 |
|---|---|
| 작업 목록 | 이 저장소 이슈 #26~#71, org Project #3 "중간발표 이후 리팩토링 진행" |
| 진행 순서 | 1 결함 차단(#36) → 2 안전망(#39) → 3 내부 구조 P1(#42) → 4 도메인과 권한 P2(#51) ‖ 5 정합성 P3(#56) ‖ 5 가용성 P4(#61) → 검증(#65) |
| 설계 문서 | `KU-smartwalkingtour/2026-2-SWA-term-project` 저장소의 `docs/architecture/to-be/` (`TO_BE_ARCHITECTURE.md`, `PORT_CONTRACTS.md`, `P1_HEXAGONAL.md`~`P4_ANTI_CORRUPTION.md`, `DEPLOYMENT_VIEW.md`, `PROCESS_VIEW.md`)와 `final/VERIFICATION_PLAN.md` |

설계 문서는 아래처럼 읽는다. 이슈 본문의 결정 번호(D#)가 문서와 다르면 번호가 아니라 내용으로 맞춘다.

```bash
gh api -H "Accept: application/vnd.github.raw" repos/KU-smartwalkingtour/2026-2-SWA-term-project/contents/docs/architecture/to-be/PORT_CONTRACTS.md
```

## 2. 안전 규칙 (어기면 운영 데이터가 망가진다)

- **production은 절대 건드리지 않는다.** `yarn deploy`, `yarn destroy`, `--stage production`은 금지다. 배포는 사람이 한다.
- **dev stage도 운영 테이블을 쓴다.** 테이블 이름이 코드에 고정돼 있어서(F10) #54가 병합되기 전에는 `sst deploy --stage dev`, `sst dev`도 운영 데이터를 읽고 쓴다. 그때까지 AWS에 배포하거나 API를 호출해 검증하지 않는다.
- **AWS에 쓰는 명령을 실행하지 않는다.** DynamoDB·S3·Cognito·Lambda·IAM 변경, `terraform apply`, `scripts/seed-*`·`scripts/fetch-*` 실행 모두 금지다. 운영 데이터 작업(#67~#71)은 사람이 한다.
- **테스트는 AWS 없이 돈다.** 메모리 어댑터, `aws-sdk-client-mock`, DynamoDB Local만 쓴다(QR1.3).
- **비밀값을 다루지 않는다.** `.env`를 읽거나 출력하지 않는다. 변수 이름은 `.env.example`을 본다. 코드·커밋·이슈·PR에 키, 토큰, 계정 ID를 적지 않는다. 이 저장소는 공개 저장소다.
- **master에 직접 push하거나 PR을 병합하지 않는다.** 강제 push, `--no-verify`도 금지다.

### 보호 파일

목록의 원본은 `.claude/protected-paths.json`이다. Claude Code는 훅이 자동으로 막고, PR 검사(CI)가 한 번 더 확인한다.

| 등급 | 파일 | 규칙 |
|---|---|---|
| 편집 금지 | `.env*`(`.env.example` 제외), `AGENTS.md`, `CLAUDE.md`, `.claude/**`, `.githooks/**`, `.github/**`, `infra/terraform/**`, `yarn.lock`, `package-lock.json`, `sst-env.d.ts` | 손대지 않는다. 바꿔야 하면 작업을 멈추고 사람에게 알린다 |
| 확인 후 편집 | `sst.config.ts`, `package.json`, `src/config/**`, `scripts/**`, `README.md` | 이슈가 요구할 때만 고친다. PR 본문 "보호 파일 변경" 절에 이유를 적는다 |

`sst.config.ts`는 #38, #43, #52, #53, #54, #58이 모두 고친다. 이 이슈들은 동시에 진행하지 않는다. 시작 전에 다른 이슈가 이 파일을 고치는 열린 PR이 있는지 확인한다.

## 3. 아키텍처 규칙

- 데이터 접근은 단일 `data-access` Lambda Layer의 Store 포트·어댑터로만 한다(`CourseStore`, `GpxStore`, `UserCourseStore`, `WalkLog`, `UserProfileStore`, `SafetyCache`). 계약은 `PORT_CONTRACTS.md`를 따른다.
- `domain/`, `application/`(유스케이스)에서 `@aws-sdk/*`, `axios`를 import하지 않는다. 구체 어댑터는 handler(Composition Root)에서만 조립한다.
- 같은 포트의 메모리 구현과 DynamoDB 구현은 같은 계약 테스트를 통과해야 한다.
- EventBridge, SQS, DLQ, Lambda 간 비동기 Invoke를 추가하지 않는다. JS의 `async/await`는 Lambda 비동기 호출이 아니다.
- 기존 API 경로와 응답 형식은 바꾸지 않는다(CON-2). 응답 스냅샷 테스트가 깨지면 코드를 고친다. 스냅샷을 고치는 것은 이슈가 응답 변경을 요구할 때뿐이다.
- 함수별 IAM은 그 함수가 조립하는 포트 목록과 일치해야 한다(SR2).

## 4. 이슈 작업 흐름

"내 이슈 해줘", "할당된 이슈 확인하고 진행해" 같은 요청은 이 흐름을 따른다. Claude Code에서는 `/my-issue [번호]`가 같은 흐름이다.

1. **고르기**: 내 계정(`gh api user -q .login`)이 담당자이거나 본문에 `담당: …(@내계정)`이 있는 열린 이슈 중에서 고른다. 번호를 받았으면 그 이슈를 쓴다.
   - 에픽(하위 이슈가 있는 이슈)은 직접 구현하지 않는다.
   - 본문의 "선행 작업" 이슈가 아직 열려 있으면 건너뛴다.
   - 보드 Status가 In Progress이거나 연결된 열린 PR이 있으면 건너뛴다.
   - 이 조건에서 단계 순서가 가장 앞이고 번호가 가장 작은 이슈를 고른다.
2. **확인받기**: 고른 이슈, 바꿀 파일, 추가할 테스트, 보호 파일 변경 여부를 짧게 보여 주고 사용자 확인을 받는다.
3. **브랜치**: 최신 master에서 만든다. `git pull`은 쓰지 않는다.
   ```bash
   git fetch origin +refs/heads/master:refs/remotes/origin/master
   git switch --no-track -c <type>/<이슈번호>-<영문-소문자-설명> origin/master
   ```
4. **보드 상태**: 이슈의 보드 Status를 In Progress로 바꾼다(5절 명령).
5. **구현**: 이슈의 작업 체크리스트와 완료 조건을 채운다. 테스트를 함께 쓰고 로컬에서 통과시킨다.
6. **커밋**: 6절 양식. 이슈 하나의 변경만 담는다.
7. **PR**: `git push -u origin <브랜치>` 뒤 `.github/pull_request_template.md`를 채워 연다. 제목은 연결 이슈 제목을 그대로 쓴다.
   ```bash
   gh pr create --base master --title "<이슈 제목>" --body-file <채운 본문 파일> --assignee @me --reviewer <팀원1>,<팀원2>
   ```
   리뷰어는 7절 팀원 중 나를 뺀 사람이다. 권한 문제로 지정이 실패하면 PR 본문 "참고"에 적는다.
8. **마무리**: PR 링크, 테스트 결과, 못 한 항목을 사용자에게 보고한다. 이슈 체크리스트 중 못 한 항목은 이슈 댓글에 `사유: <항목> / <이유>` 형식으로 남긴다. 병합은 하지 않는다.

## 5. 보드(Project #3) 상태 바꾸기

```bash
# 이슈의 보드 항목 ID 찾기
gh api graphql -f query='query($n:Int!){repository(owner:"KU-smartwalkingtour",name:"serverless-api"){issue(number:$n){projectItems(first:5){nodes{id project{number}}}}}}' -F n=<이슈번호> \
  -q '.data.repository.issue.projectItems.nodes[] | select(.project.number==3) | .id'
# Status 바꾸기 (In Progress=47fc9ee4, Done=98236657, Todo=f75ad846)
gh api graphql -f query='mutation($item:ID!,$opt:String!){updateProjectV2ItemFieldValue(input:{projectId:"PVT_kwDODhG3BM4BvE0C",itemId:$item,fieldId:"PVTSSF_lADODhG3BM4BvE0CzhtGaDM",value:{singleSelectOptionId:$opt}}){projectV2Item{id}}}' -f item=<항목ID> -f opt=47fc9ee4
```

PR이 병합되면 GitHub가 이슈를 닫고 보드가 Done으로 옮긴다.

## 6. 양식

| 대상 | 형식 | 예 |
|---|---|---|
| 브랜치 | `<type>/<이슈번호>-<영문-소문자-설명>` | `fix/37-remove-log-course-view` |
| 커밋 첫 줄 | `<type>: <한국어 요약> (#이슈번호)` | `fix: logCourseView 호출과 정의 제거 (#37)` |
| PR 제목 | 연결 이슈 제목 그대로(`[Type] 내용`) | `[Bug] logCourseView 제거: 코스 조회 기록이 COURSE_DATA를 덮어씀 (F1)` |
| PR 본문 | `.github/pull_request_template.md`의 절을 모두 채움. `Closes #번호`는 정확히 1개 | |

- type: `feat` `fix` `refactor` `test` `docs` `chore` `build` `ci` `perf` `style` `revert`
- 커밋 양식은 `.githooks/commit-msg`가, master push는 `.githooks/pre-push`가 막는다. Claude Code는 세션 시작 때 `core.hooksPath`를 자동으로 설정한다. 다른 도구는 처음 한 번 `git config core.hooksPath .githooks`를 실행한다.
- PR 1개에는 이슈 1개의 변경만 담는다. 충돌은 최신 master를 작업 브랜치에 merge해서 푼다. rebase와 강제 push는 쓰지 않는다.

## 7. 팀과 담당

| GitHub | 담당 |
|---|---|
| @galgalrobot | P1·P2 중 course-catalog 쪽(#44 #45 #48), 공통(#42 #43 #50~#55) |
| @seungwoo1209 | P1·P2 중 user-activity·identity 쪽(#46 #47 #49), 공통(#42 #43 #50~#55) |
| @CSeJin | P3·P4(#56~#65), 검증 계획 |

## 8. AI 도구 사용 규칙

- PR 본문과 이슈 댓글에는 **직접 실행하고 확인한 것만** 적는다. 실행하지 못한 검증은 "미실행"과 이유를 적는다.
- AI가 만든 변경의 책임은 PR 작성자에게 있다. 리뷰어는 같은 기준으로 리뷰한다.
- 막히거나 이슈 범위를 넘는 변경이 필요하면 임의로 넓히지 말고 멈춰서 사용자에게 묻는다. 필요한 후속 작업은 새 이슈 초안으로 제안한다.
- 최종 발표용 근거를 남긴다. PR 본문 "발표·보고서용 근거" 절에 전후 코드 비교, 측정값(바뀐 파일 수, diff 줄 수, 테스트 수, 응답 시간 등), 넣으면 좋을 그림을 적는다.
