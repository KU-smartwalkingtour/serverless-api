---
description: 내 담당 이슈를 골라 구현하고 PR을 연다 (번호를 주면 그 이슈)
argument-hint: "[이슈번호]"
---

AGENTS.md "4. 이슈 작업 흐름"을 그대로 따른다. 인자: `$ARGUMENTS`

1. 인자가 있으면 그 이슈를, 없으면 아래로 후보를 모은다.
   ```bash
   gh issue list -R KU-smartwalkingtour/serverless-api --state open --assignee @me --json number,title
   gh issue list -R KU-smartwalkingtour/serverless-api --state open --search "\"@$(gh api user -q .login)\" in:body" --json number,title
   ```
   후보마다 하위 이슈 여부(`gh api repos/KU-smartwalkingtour/serverless-api/issues/<번호>/sub_issues`), 본문의 "선행 작업", 연결된 열린 PR(`gh pr list -R KU-smartwalkingtour/serverless-api --search "<번호> in:body" --state open`)을 확인해 AGENTS.md 4-1의 조건으로 거른다.
2. 고른 이슈와 이유, 건너뛴 이슈와 이유를 표로 보여 준다. 이어서 이슈 본문, 부모 에픽, 관련 설계 문서(AGENTS.md 1절)를 읽고 구현 계획(바꿀 파일, 보호 파일 해당 여부, 추가할 테스트)을 보여 준 뒤 **사용자 확인을 받고** 진행한다.
3. 작업 트리에 커밋 안 된 변경이 있으면 시작하지 말고 사용자에게 알린다.
4. 브랜치 생성 → 보드 In Progress → 구현·테스트 → 양식에 맞춘 커밋 → push → PR 생성 순서로 진행한다. 명령은 AGENTS.md 4~6절에 있다.
5. 끝나면 PR 링크, 테스트 명령과 결과, 못 한 항목과 이유를 보고한다. PR은 병합하지 않는다.
