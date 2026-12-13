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
   - 가입 응답의 `userConfirmed`는 항상 `true`라 근거가 되지 않는다. `sst dev` 출력에 트리거 로그가 보이지 않을 수도 있다(실측 때 보이지 않았다).
3. 같은 계정으로 `POST /auth/login`을 부르고, 읽기 전용 Cognito 조회(AdminGetUser)로 `UserStatus`와 `email_verified`를 본다.
   - 가입 코드는 확인 호출이 실패하면 다음 단계(`email_verified=true`)를 건너뛴다. 그래서 `email_verified=false`가 트리거 실패의 근거다. `true`면 트리거가 실행되지 않은 것이라 측정이 무효다.
   - `CONFIRMED`와 로그인 200이면 트리거가 실패해도 **확인이 유지된다**(되돌려지지 않음).
   - `UNCONFIRMED`와 401 "이메일 인증이 완료되지 않았습니다."이면 **확인이 되돌려진다**.
   - 트리거가 붙었는지는 읽기 전용 DescribeUserPool의 `LambdaConfig.PostConfirmation`으로 본다.
4. 패치를 되돌리고(`git apply -R`), `sst dev`가 다시 만든 `sst-env.d.ts`도 되돌린다(`git restore sst-env.d.ts`). `sst dev`를 다시 켜서 트리거를 떼고, `LambdaConfig.PostConfirmation`이 없는지(`None`) 확인한다.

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
| ① 트리거 실패 | 2026-12-13 | 트리거가 붙은 상태에서 가입한 계정이 `CONFIRMED`, `email_verified=false`, 로그인 200. 같은 풀의 다른 계정은 모두 `email_verified=true`다. 확인 호출이 트리거 실패로 예외를 던졌지만 계정은 확인된 채 남았다 | **트리거가 실패해도 Cognito 확인은 되돌려지지 않는다.** #58은 "확인된 계정 + 프로필 없음"을 전제로 보정 경로(로그인·프로필 조회 때 생성)를 반드시 두고, 트리거를 멱등으로 만든다 |
| ② GSI 반영 시간 | 2026-12-13 | 30회 모두 첫 재조회(조회 응답 직후 목록 1회 호출)에서 반영됨(`firstPollHitRate` 1, 오류 0). 측정값 p50 269ms, p95 360ms, 최대 1790ms는 목록 호출 한 번의 시간과 같은 수준(`viewMs` p50 266ms)이라 GSI 반영 자체는 그보다 짧다 | 서버 쪽 재시도는 두지 않는다. "직후 목록 반영"은 1초 안의 재조회로 충분하다(#55) |
| ③ P4 응답 시간 | 2026-12-13 19:12 (공유 dev) | 대기질(cold): 20/20 정상, p50 314ms, p95 375ms. 날씨 통합(cold): HTTP 20/20 200이지만 날씨 출처는 11/20이 `unavailable`이고 그 응답은 모두 약 3.1초(기한에서 잘림). 날씨 정상 8회(1회 누락)는 377~490ms 5회, 1175·1522ms 2회, 2658ms 1회. 캐시 적중(warm)은 세 경로 모두 30~105ms. 의료시설은 cold와 warm 모두 즉시(34~162ms) 503 | 3초 기한, 5회/30초, TTL 모두 유지(근거는 `services/safety-info/providers.js` 주석). 기상청은 가끔 응답이 멈추는데, 지금 재시도는 첫 시도가 기한 전체를 써서 효과가 없다. 시도당 timeout과 격자 변환 로컬 계산은 #143, 의료시설 503 원인 조사는 #144 |

## #143 재측정 (시도당 timeout, 격자 변환 로컬 계산)

같은 시간대에 A(공유 dev, master 코드)와 B(개인 stage, #143 코드)를 번갈아 쟀다. 명령은 ③과 같다(`--samples 20 --repeat 5`).

| 회차 (2026-12-13 KST) | A 날씨 `unavailable` | B 날씨 `unavailable` | A 날씨 cold p50 / p95 | B 날씨 cold p50 / p95 |
|---|---|---|---|---|
| 20:53 / 20:55 | 6/20 | 0/20 | 490 / 3138 ms | 371 / 864 ms |
| 20:56 / 20:57 | 5/20 | 0/20 | 389 / 3090 ms | 359 / 618 ms |
| 합계 | 11/40 (3초 초과 11건) | 0/40 (3초 초과 0건) | | |

- 같은 날 20:25의 A 단독 회차도 8/20이었다.
- B의 1초 넘는 응답(2626ms, 1391ms)은 각 회차의 첫 요청(Lambda cold start)이다. A에도 같은 패턴이 있다. 재시도 흔적(약 1.7초 이상)은 없었다.
- 해석: 개선은 격자 변환 API 호출을 없앤 효과다. 응답 멈춤은 주로 격자 변환 API에서 났던 것으로 본다. 시도당 timeout은 이번 표본에서 발동하지 않았고, 예보 API가 멈출 때의 안전장치로 둔다.
- 대기질은 두 쪽 모두 20/20 정상이고, 의료시설은 두 쪽 모두 503이다(#144).

## #144 재측정 (의료시설 검색)

공유 dev의 의료시설 503은 원인이 두 가지였다. 키가 이 API(B552657 HsptlAsembySearchService)에 승인돼 있지 않았고(403, 코드 30), 이 API는 기본으로 XML을 주는데 어댑터는 JSON만 읽었다. 새 키로 바꾸고 요청에 `_type=json`을 붙인 코드(#144)를 개인 stage에 배포해 쟀다. 명령은 `--routes medical --samples 20 --repeat 5`다.

| 측정 (2026-12-13 22:02 KST, 개인 stage) | HTTP | 출처 상태 | 응답 시간 | 3초 초과 |
|---|---|---|---|---|
| cold (서울 20개 구) | 200 20/20 | `ok` 20/20 | min 469, p50 508, p95 683, max 2451 ms | 0 |
| warm (같은 구 5회) | 200 5/5 | `ok` 5/5 | min 28, p50 34, p95 54 ms | 0 |

- 캐시 적중은 외부 호출보다 약 470ms(p50) 빠르다.
- TTL 1일 근거: 병·의원 목록과 진료 시간은 하루 안에 자주 바뀌지 않는다. 캐시 적중 시간은 날씨·대기질(30~105ms)과 같은 범위다. 1일 동안 같은 응답을 줘도 된다고 보고 유지한다.
- cold 최대 2451ms 1건이 어떤 요청이었는지(첫 요청의 Lambda cold start인지, 재시도인지)는 확인하지 않았다. 3초 기한 안이다.
- 공유 dev 수치는 병합·배포 뒤 다시 잰다.

개인 stage에서 잴 때 주의할 점:
- `sst dev`가 아니라 `sst deploy`로 배포한다. `sst dev`로 띄운 적이 있는 stage는 함수 `Handler`가 `bootstrap`(Live 모드 중계)으로 남아 있을 수 있다. `aws lambda get-function-configuration`으로 확인한다.
- `layers/data-access/pins.json`에 그 stage가 없으면 기존 함수는 처음 연결된 Layer를 계속 쓴다. 측정 전에 로컬에서만 그 stage의 함수를 `"published"`로 두고 배포한 뒤 되돌린다.
