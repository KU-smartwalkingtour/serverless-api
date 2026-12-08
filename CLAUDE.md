@AGENTS.md

## Claude Code 전용

- 세션을 열면 `.claude/hooks/session-start.mjs`가 git 훅 경로를 설정하고, 현재 브랜치와 내 담당 이슈를 알려 준다.
- `.claude/hooks/guard.mjs`가 보호 파일 편집, production·AWS 쓰기 명령, 강제 push, 훅 우회를 막거나 확인을 요청한다. 막히면 우회하지 말고 이유를 사용자에게 알린다.
- 이슈 작업은 `/my-issue` 또는 `/my-issue <번호>`로 시작한다.
- 개인 설정은 `CLAUDE.local.md`, `.claude/settings.local.json`에 둔다(커밋되지 않음).
