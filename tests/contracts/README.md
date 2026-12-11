# 포트 계약 테스트 (#41)

`PORT_CONTRACTS.md` 1절의 "보장"을 테스트로 옮긴 것이다. 같은 포트의 구현(메모리, DynamoDB)은 같은 계약 묶음을 통과해야 한다(LSP, QR1.3).

| 파일 | 내용 |
| --- | --- |
| `*.contract.js` | 포트별 계약 묶음. `describe<Port>Contract(name, makeHarness, { supports })` 하나를 내보낸다. 파일 이름이 `*.test.js`가 아니라서 jest가 직접 실행하지 않는다 |
| `memory/` | 포트별 가장 단순한 메모리 구현 |
| `memory.contract.test.js` | 메모리 구현에 계약 묶음을 돌린다 |
| `support/` | 하네스 도구, 오류 종류(`error.name`으로 비교), 포트 상수 |

## 새 구현을 넣는 법 (#44, #46, #47 등)

1. 구현을 만드는 하네스 함수를 쓴다. 테스트마다 새로 불리며 `{ store, inspect?, simulate?, cleanup? }`를 돌려준다. 입력·출력은 각 `*.contract.js` 머리 주석에 있다.
2. `describe<Port>Contract('DynamoCourseStore', makeHarness, { supports: [...] })`를 새 `*.test.js`에서 부른다. AWS는 `aws-sdk-client-mock` 또는 DynamoDB Local로만 바꿔 끼운다.
3. `supports`에 지원하는 능력을 적으면 `[DynamoDB 전용]` 검사가 실행된다. 적지 않은 능력의 검사는 jest 결과에 skipped로 남는다.

| 포트            | 능력              | 검사                                                       |
| --------------- | ----------------- | ---------------------------------------------------------- |
| CourseStore     | `paging`          | 응답이 여러 페이지로 나뉘어도 끝까지 읽음                  |
| CourseStore     | `batchGetLimit`   | BatchGet 한 번에 100개를 넘기지 않음                       |
| CourseStore     | `unprocessedKeys` | 미처리 키 재시도, 끝내 남으면 거부                         |
| UserCourseStore | `eventualIndex`   | GSI 반영 뒤 최근 목록 최신순                               |
| WalkLog         | `transaction`     | 쓰기 실패 시 기록·누적 둘 다 미반영, 재시도는 한 번만 반영 |
| SafetyCache     | `ttlAttribute`    | TTL 속성을 epoch 초 정수로 저장                            |

#43에서 `layers/data-access`를 만들 때 `memory/`와 `support/errors.js`, `support/ports.js`를 Layer로 옮긴다.
