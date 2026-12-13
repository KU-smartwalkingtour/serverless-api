# dev 선행 검증 (#70)

설계에서 가정한 동작과 수치를 dev에서 먼저 재고, 설정값을 확정한다(보고서 10.2). 측정은 사람이 한다. AI 도구는 AWS 명령을 실행하지 않는다(AGENTS.md 2절).

| 항목 | 질문 | 어디서 | 결과를 쓰는 곳 |
|---|---|---|---|
| ① 트리거 실패 | Post-Confirmation 트리거가 실패하면 Cognito의 확인(CONFIRMED)이 되돌려지는가 | 개인 스테이지(`sst dev`) | #58 |
| ② GSI 반영 시간 | 최근 본 코스가 `GET /user/courses/recent-courses`에 나타나기까지 얼마나 걸리는가 | 개인 스테이지(`sst dev`) | #55 |
| ③ P4 수치 | 외부 정보 경로의 응답 시간이 3초 기한, 5회/30초 차단, TTL과 맞는가 | 공유 dev(배포된 Lambda) | #63 |

## 공통 준비

- production 주소와 stage에서는 측정하지 않는다. 스크립트는 API Gateway 기본 주소(`https://….execute-api.….amazonaws.com`)만 받고, production 도메인과 `prod`가 들어간 stage를 거부한다.
- 스크립트는 AWS SDK를 쓰지 않고 지정한 API만 HTTP로 부른다. 토큰과 비밀번호는 출력하지 않는다.
- 측정 결과로 보고할 것은 각 스크립트 마지막 줄의 `RESULT {...}` JSON이다. API 주소, 이메일, 비밀번호, 토큰은 보고에 넣지 않는다.

PowerShell에서 환경 변수를 정한다. 비밀번호는 화면에 보이지 않게 입력한다.

```powershell
$env:MEASURE_API = '<SST 출력의 api 값>'
$env:MEASURE_STAGE = '<stage 이름>'
$env:MEASURE_EMAIL = '<그 stage의 테스트 계정 이메일>'
$env:MEASURE_PASSWORD = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR((Read-Host '비밀번호' -AsSecureString)))
```

## ① Post-Confirmation 트리거 실패

항상 실패하는 트리거를 개인 스테이지 User Pool에만 임시로 붙인다. 패치는 공유 dev와 production에는 붙지 않게 조건을 둔다. **커밋하지 않고, 확인이 끝나면 되돌린다.**

1. 임시 패치를 적용하고 `sst dev`를 다시 켠다.
   - 패치는 `sst.config.ts`에 `triggers.postConfirmation`을 넣는다. 함께 `measure-tmp/failingPostConfirmation.js`(항상 throw)를 만든다.
2. 새 이메일로 `POST /auth/register`를 부른다.
   - 현재 가입은 확인(`AdminConfirmSignUp`) 실패를 로그만 남기고 201을 돌려준다.
   - `sst dev` 출력에 `measure-tmp: failing post confirmation`이 보이면 트리거가 실행된 것이다.
3. 같은 계정으로 `POST /auth/login`을 부른다.
   - 200이면 트리거가 실패해도 **확인이 유지된다**(되돌려지지 않음).
   - 401 "이메일 인증이 완료되지 않았습니다."이면 **확인이 되돌려진다**.
   - 선택: 읽기 전용 `aws cognito-idp admin-get-user --user-pool-id <개인 풀> --username <이메일> --query UserStatus`로 `CONFIRMED`·`UNCONFIRMED`를 본다.
4. 패치를 되돌리고(`git apply -R`) `sst dev`를 다시 켜서 트리거를 뗀다.

## ② GSI 반영 시간

개인 스테이지에 픽스처 코스 2개(`seoultrail_dev_fixture_1`, `_2`)가 있어야 한다([ONBOARDING](../ONBOARDING.md)의 개인 스테이지 준비 절).

```powershell
node scripts/measure/gsi-lag.js --runs 30 --interval 100
```

- 코스 2개를 번갈아 상세 조회하고, 응답 직후부터 100ms 간격으로 최근 목록을 다시 불러 그 코스가 첫 항목이 될 때까지 시간을 잰다.
- `lagMs`: 반영 시간 분포(ms). 재조회 간격과 목록 호출 시간만큼 크게 잡힌다(상한값으로 쓴다).
- `firstPollHitRate`: 첫 재조회에서 이미 반영된 비율.
- `sst dev`에서는 Lambda가 내 PC에서 돌지만, GSI 반영은 DynamoDB 쪽 동작이라 측정 대상에 영향이 작다.

## ③ P4 수치

배포된 Lambda에서 재야 한다. `sst dev`는 함수가 내 PC에서 돌아 외부 API 호출 시간이 실제와 다르다. 공유 dev API와 공유 dev 테스트 계정을 쓴다.

```powershell
node scripts/measure/safety-latency.js --samples 20 --repeat 5
```

- `cold`: 요청마다 다른 위치(약 10km 이상 떨어진 좌표, 서울 25개 구)라 캐시를 비켜 간 외부 호출 시간이다.
- `warm`: 같은 위치를 다시 부른 캐시 적중 시간이다.
- `over3s`: 3초를 넘긴 응답 수. `sources`: 출처별 `ok`·`stale`·`unavailable` 개수.
- 외부 API 할당량을 쓰므로 기본값보다 크게 늘리지 않는다.
- 차단(5회/30초)과 기한(3초)이 실제로 작동하는지(지연·실패 주입)는 #65에서 검증한다. 여기서는 그 값이 실제 응답 시간·실패율에 비해 적절한지만 본다.

## 결과

측정 후 채운다.

| 항목 | 측정 일시 | 결과 | 결정 |
|---|---|---|---|
| ① 트리거 실패 | | | |
| ② GSI 반영 시간 | | | |
| ③ P4 응답 시간 | | | |
