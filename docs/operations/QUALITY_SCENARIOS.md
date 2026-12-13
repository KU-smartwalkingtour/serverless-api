# 품질 시나리오 검증 (#65)

P3(정합성)와 P4(가용성) 변경이 중간보고서 8.2의 품질 속성 시나리오를 만족하는지 확인한 결과다.
시나리오 원문은 설계 저장소 `docs/architecture/to-be/TO_BE_ARCHITECTURE.md`의 품질 시나리오 표와 같다.

- 테스트는 AWS 없이 돈다(QR1.3). handler를 실제로 조립하고 외부 경계만 바꾼다.
  - DynamoDB: 조건식·트랜잭션을 실제로 평가하는 가짜 테이블(`tests/contracts/support/fakeDynamoTable.js`)
  - Cognito: 계정 상태를 기억하는 가짜 User Pool(`tests/quality/support/fakeCognito.js`)
  - 외부 API: axios mock
- 테스트로 재현할 수 없는 부분은 dev 실측으로 확인한다. 실제 DynamoDB 경합, Cognito 트리거 동작, 실제 지연이 여기에 해당한다(`docs/operations/DEV_MEASUREMENTS.md`, `scripts/measure/`).

실행 명령:

```bash
npx jest tests/quality                  # 품질 시나리오 27개 (QR3.1 4개는 실제 시간으로 각 약 3초)
QR_REPORT=1 npx jest tests/quality/qr3-1   # QR3.1 응답 시간을 출력
```

## 결과 요약

| QR | 측정 기준 (보고서 8.2) | 테스트 결과 | dev 실측 | 판정 |
|---|---|---|---|---|
| QR2.1 | 같은 Idempotency-Key로 동시에 10회 보내도 누적 거리 증가 1회 | 증가 1회, 기록 1건, 10개 응답 동일. 다른 거리 409. 대조군(서로 다른 키 10회)은 10회 모두 반영 | 공유 dev 5회차 × 동시 10회: 5/5회차 증가 1회, 응답 동일, 다른 거리 409(아래) | 충족 |
| QR2.2 | 프로필 없는 확인 계정 0건(트리거 + 로그인 보정) | 트리거 실패 → 로그인 또는 프로필 조회에서 보정 → 0건. 트리거·보정이 겹쳐도 프로필 1개 | 트리거 실패에도 계정은 `CONFIRMED`(#70 ①). 개인 stage에서 트리거 실패 주입 → 가입 201 → 로그인·조회 보정 200(#58 PR) | 충족 |
| QR2.2 | 탈퇴 각 단계 실패 후 재호출로 완료, 남은 사용자 데이터 0건, refresh 재발급 거부 | 5개 단계 각각 실패 → 500 → 재호출 200 → 데이터 0건, 프로필 비활성, 토큰 폐기, 계정 비활성, refresh·로그인 401. 탈퇴 시각은 처음 값 유지 | 미실행(공유 dev 계정 탈퇴가 필요해서) | 테스트 충족 |
| QR2.3 | 최근 기록 쓰기 완료, GSI 반영 후 목록 확인, COURSE_DATA 쓰기 시도는 AccessDenied | 상세 조회 응답 전에 `USER_COURSE` 기록 완료 → GSI 반영 전 목록에 없음 → 반영 후 보임. COURSE_DATA 변경 0. 흐름의 모든 DynamoDB 명령이 각 함수 IAM에 허용되고, 세 도메인 함수 모두 COURSE_DATA 쓰기 5종이 IAM에서 거부됨 | GSI 반영: 30/30회가 첫 재조회에서 보임(#70 ②) | 충족. AccessDenied는 IAM 정책 평가로 확인(실제 AWS 호출은 안 함) |
| QR3.1 | 외부 10초 지연 시 3초 이내 응답, 출처별 상태 포함 | 아래 표. 외부 대기는 3초에서 끊기고 부분 응답·stale·503과 출처 상태를 준다 | 공유 dev에서 기상청이 멈춘 응답 약 3.1초(#70 ③). #143 뒤 개인 stage 3초 초과 0/40 | 충족. 응답 전체는 3초에 조립 시간이 더해진다(아래 참고) |

## QR2.1 동시 요청 (`tests/quality/qr2-1-walk-idempotency.test.js`)

| 시나리오 | 결과 |
|---|---|
| 같은 키 동시 10회 | HTTP 200 ×10, 응답 본문 1종류, `WALK#` 기록 1건, 누적 +2.5km(1회) |
| 대조군: 다른 키 10개 동시 | 기록 10건, 누적 +10km(갱신 유실 없음) |
| 같은 키 10회 ×2종 + 다른 키 1회를 섞어 동시 | 키마다 1회씩, 기록 3건 |
| 같은 키에 다른 거리 | 409, 누적 그대로 |
| 트랜잭션 실패(Throttling) 뒤 같은 키 동시 10회 재전송 | 첫 요청 5xx·기록 0건 → 재전송 200 ×10, 기록 1건 |

한계: 가짜 테이블은 명령마다 원자적으로 적용하는 방식으로 DynamoDB를 흉내 낸다. 실제 서비스의 조건부 트랜잭션 경합(`TransactionCanceledException`의 `TransactionConflict`)은 재현하지 않는다. 그래서 dev 실측 스크립트를 함께 둔다.

### QR2.1 dev 실측 (`scripts/measure/walk-idempotency.js`)

**쓰기 요청이다.** 측정 계정의 걷기 기록과 누적 거리가 회차마다 `--distance`만큼 늘어난다(기본 0.01km). production은 스크립트가 거부한다.

```bash
MEASURE_API=<dev api> MEASURE_STAGE=dev MEASURE_EMAIL=<측정 계정> MEASURE_PASSWORD=<비밀번호> \
  node scripts/measure/walk-idempotency.js --rounds 5 --concurrency 10
```

판정: `exactOnceRounds`가 `rounds`와 같고 `increments`가 `{"1": rounds}`면 충족이다. `conflictHttp`는 409여야 한다.

| 측정 일시 | stage | 결과 |
|---|---|---|
| 2026-12-13 22:46 KST | 공유 dev (#147 병합 후 master) | `--rounds 5 --concurrency 10 --distance 0.01`. 5/5회차 누적 증가 정확히 1회(`increments {"1":5}`), 회차마다 10개 응답 동일(5/5), HTTP 200 50/50, 같은 키 다른 거리 409 5/5. 응답 시간 p50 168ms, p95 1556ms, 최대 1678ms |

- 실제 DynamoDB의 조건부 트랜잭션에서도 동시 10회가 한 번만 반영됐다. 테스트에서는 재현하지 못한 부분이다.
- p95·최대가 1.5초대인 요청이 있었다. 동시 요청의 트랜잭션 충돌 처리인지, Lambda cold start인지는 요청별로 나눠 보지 않아 확인하지 않았다. 측정 기준(증가 1회)과는 관계없다.

## QR2.2 신원 생명주기 (`tests/quality/qr2-2-identity-lifecycle.test.js`)

가입 확인 트리거 handler(`services/identity-post-confirmation`)를 가짜 Cognito의 `AdminConfirmSignUp`에 연결했다.

| 시나리오 | 중간 상태 | 수렴 |
|---|---|---|
| 정상 가입 | 없음 | 트리거가 프로필 생성, 가입 API는 프로필을 쓰지 않음 |
| 트리거 실패 | 확인 계정 1, 프로필 0 | 로그인 보정 → 0건, 로그인 응답 `user`에 id·nickname |
| 트리거 실패 + 로그인 보정도 실패 | 로그인 200(`user`는 email만) | 프로필 조회 보정 → 200, 0건 |
| 트리거 실패 후 로그인 3회 동시 | | 프로필 1개 |

탈퇴는 가입 → 저장 코스 → 걷기 기록 → 레거시 토큰 행을 만든 뒤 진행했다.

| 실패를 넣은 단계 | 첫 호출 | 재호출 | 최종 상태 |
|---|---|---|---|
| 없음 | 200 | | 아래 공통 |
| 1단계 사용자 데이터 삭제(BatchWriteItem) | 500 | 200 | 공통 |
| 2단계 프로필 비활성(UpdateItem) | 500 | 200 | 공통 |
| 2단계 레거시 토큰 폐기(UpdateItem) | 500 | 200 | 공통 |
| 3단계 계정 비활성(AdminDisableUser) | 500 | 200 | 공통 |
| 3단계 전역 로그아웃(AdminUserGlobalSignOut) | 500 | 200 | 공통 |

공통 최종 상태는 다음과 같다.
- `USER_COURSE` 행 0건, 프로필 `is_active=false`, 활성 토큰 행 0건
- Cognito 계정 비활성
- 이전 refresh token 재발급 401, 로그인 401
- 재호출해도 `deleted_at`은 처음 값이다.

한계: Cognito 토큰 만료(access token 15분)와 실제 오류 문구는 가짜가 흉내 내지 않는다. 트리거 실패 시 확인 상태가 유지되는 동작은 #70에서 실제 Cognito로 확인했다.

## QR2.3 기록 경로 (`tests/quality/qr2-3-recent-course-path.test.js`)

CourseCatalog handler(상세·경로 조회)와 UserActivity handler(최근 목록)를 같은 가짜 DynamoDB에 붙이고, GSI는 최종 일관성으로 흉내 냈다.

- `GET /courses/{id}` 응답 전에 `RECENT#<id>` 행이 `viewed_at`·`updated_at`과 함께 생긴다(D14: 쓰기 후 응답).
- GSI 반영 전 목록에는 없고, 반영 후 목록에 보인다. 실제 반영 시간은 #70 ②: 30/30회가 첫 재조회에서 보였다.
- 경로 조회(`/coordinates`)도 같은 행을 갱신한다. 행은 1개이고, `viewed_at`은 처음 값이며, `updated_at`만 바뀐다.
- 없는 코스는 기록하지 않는다(404).
- 이 흐름에서 두 함수가 보낸 DynamoDB 명령을 `sst.config.ts`의 함수별 IAM 정책으로 평가했다. 모두 허용됐고, COURSE_DATA에 대한 쓰기 명령은 없었다.
- CourseCatalog·UserActivity·Identity 세 함수 모두 COURSE_DATA에 대한 `PutItem`·`UpdateItem`·`DeleteItem`·`BatchWriteItem`·`TransactWriteItems`가 IAM에서 거부된다(AccessDenied).

## QR3.1 외부 지연 (`tests/quality/qr3-1-external-delay.test.js`)

외부 API가 10초 뒤에 응답하도록 했다. 기한·재시도·시계는 모두 실제 시간으로 돌렸다.

| 시나리오 | 상태 | 출처 상태 | 응답 시간(로컬 3회) |
|---|---|---|---|
| `GET /weather`, 기상청만 지연 | 200 | `weather=unavailable`, `airQuality=ok` | 3,016 / 3,021 / 3,018 ms |
| `GET /weather`, 캐시 만료 뒤 둘 다 지연 | 200 | `weather=stale`, `airQuality=stale` | 3,009 / 3,009 / 3,012 ms |
| `GET /weather`, 둘 다 지연, 캐시 없음 | 503 | 둘 다 `unavailable` | 3,014 / 3,018 / 3,029 ms |
| `GET /medical/search`, NMC 지연 | 503 | `medical=unavailable` | 3,014 / 3,019 / 3,011 ms |

- 외부 대기는 요청 기한 3초에서 끊긴다. 첫 시도는 1.5초에서 끊고, 0.1~0.3초 대기한 뒤 남은 기한 안에서 한 번 더 부른다(#143).
- **응답 전체 시간은 3초에 응답 조립 시간이 더해진다.** 로컬에서는 +9~29ms였다. 공유 dev에서는 Lambda·API Gateway 구간이 더해져 약 3.1초였다(#70 ③). "3초 이내"를 클라이언트가 받는 시각까지로 엄격하게 읽으면 기한을 약 2.8초로 줄여야 한다. 기한 조정은 이 이슈 범위 밖이라 후속 검토로 남긴다.
- 테스트 기준: 응답 시간이 2.5초보다 길고(실제로 기한까지 기다렸는지) 3.5초보다 짧다. CI 장비의 속도 차이를 감안한 여유다.
- 측정상 주의: 처음에 시계(`Date`)를 고정한 채 재니 남은 기한이 줄지 않아 3.2~3.3초가 나왔다. 기한 계산이 `Date.now`를 쓰기 때문이다. 지금은 시계도 실제 시간으로 돈다.
