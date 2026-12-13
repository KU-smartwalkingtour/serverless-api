const { assertImplements } = require('./ports');
const { KmaAdapter } = require('./adapters/kma/KmaAdapter');
const { OpenMeteoAdapter } = require('./adapters/open-meteo/OpenMeteoAdapter');
const { NmcAdapter } = require('./adapters/nmc/NmcAdapter');
const { DynamoSafetyCache } = require('data-access/adapters/dynamo/DynamoSafetyCache');
const { withDeadline } = require('./resilience/withDeadline');
const { withRetry } = require('./resilience/withRetry');
const { CircuitBreaker, withCircuitBreaker } = require('./resilience/circuitBreaker');
const { withCache } = require('./resilience/withCache');
const {
  weatherKey,
  airQualityKey,
  medicalKey,
  weatherStaleKey,
  airQualityStaleKey,
} = require('./resilience/cacheKeys');

/**
 * safety-info의 Provider 조립 (Composition Root의 외부 정보 부분).
 *
 * 제공자를 바꾸려면 어댑터를 하나 추가하고 createSafetyProviders의 해당 줄만 바꾼다(QR1.2, OCP).
 * 장애 대응 정책은 같은 포트를 구현한 래퍼로 바깥부터 감싼다(D15, P4 1절):
 *   캐시 → Circuit Breaker → 재시도 → 기한 → 어댑터
 * 캐시 래퍼는 안쪽이 실패하면 stale 값을 대신 준다(D16). 캐시가 없으면(SAFETY_CACHE_TABLE_NAME 없음)
 * stale도 없으므로 실패는 그대로 unavailable이 된다.
 */

const SECOND = 1000;
const HOUR = 60 * 60 * SECOND;

/**
 * 수치는 #70 dev 실측(2026-12-13, 공유 dev, docs/operations/DEV_MEASUREMENTS.md)으로 확정했다.
 * - budgetMs 3초 유지: 기상청은 0.5초 안에 답하거나(정상 8회 중 5회) 3초가 지나도 답이 없었다(20회 중 11회).
 *   기한을 늘려도 효과가 작다. 대기질은 p95 375ms로 여유가 있다. 사용자 응답은 기한 + 약 0.1~0.2초다.
 * - 재시도: 첫 시도가 남은 기한 전체를 쓰므로 응답이 멈춘 경우에는 재시도할 시간이 없다. 시도당 timeout은 #143에서 다룬다.
 * - failureThreshold·openMs: 실측 중 차단이 열리지 않았다(실패가 성공 사이에 섞여 연속 5회가 되지 않음). #65에서 검증한다.
 * - ttlMs: 캐시 적중은 30~80ms다. 기상청 초단기예보 갱신 주기(1시간)에 맞춰 날씨·대기질 1시간을 유지한다.
 *   의료시설 1일은 dev에서 외부 API가 503을 줘 측정하지 못했다(#144).
 */
const SETTINGS = {
  budgetMs: 3 * SECOND, // 요청 하나의 외부 호출 기한 (QR3.1)
  retries: 1,
  retryBaseDelayMs: 200,
  minAttemptMs: 300, // 재시도 한 번에 최소로 남아 있어야 할 시간
  failureThreshold: 5,
  openMs: 30 * SECOND,
  ttlMs: { weather: HOUR, airQuality: HOUR, medical: 24 * HOUR },
};

const PROVIDERS = {
  weather: { port: 'WeatherProvider', keyOf: weatherKey, staleKeyOf: weatherStaleKey },
  airQuality: { port: 'AirQualityProvider', keyOf: airQualityKey, staleKeyOf: airQualityStaleKey },
  medical: { port: 'MedicalFacilityProvider', keyOf: medicalKey },
};

const newBreakers = (settings = SETTINGS, now = Date.now) =>
  Object.fromEntries(
    Object.keys(PROVIDERS).map((name) => [
      name,
      new CircuitBreaker({
        failureThreshold: settings.failureThreshold,
        openMs: settings.openMs,
        now,
      }),
    ]),
  );

// Lambda 실행 환경(인스턴스) 단위로 유지되는 차단 상태. 호출마다 새로 만들지 않는다.
const breakers = newBreakers();

/** 테스트용: 모듈 범위 차단 상태를 닫힌 상태로 되돌린다 */
const resetCircuitBreakers = () => Object.values(breakers).forEach((b) => b.reset());

/**
 * 어댑터를 래퍼로 감싸 Provider를 만든다.
 * @param {{ weather: object, airQuality: object, medical: object }} adapters
 * @param {{ cache?: import('data-access/ports/SafetyCache').SafetyCache|null, settings?: typeof SETTINGS,
 *           breakers?: Record<string, CircuitBreaker>, now?: () => number,
 *           sleep?: (ms: number) => Promise<void>, random?: () => number }} [options]
 */
const buildSafetyProviders = (adapters, options = {}) => {
  const {
    cache = null,
    settings = SETTINGS,
    breakers: breakerSet = breakers,
    now = Date.now,
    sleep,
    random,
  } = options;

  const resilient = (name) => {
    const { port, keyOf, staleKeyOf } = PROVIDERS[name];
    let provider = assertImplements(port, adapters[name]);
    provider = withDeadline(port, provider, { provider: name, budgetMs: settings.budgetMs, now });
    provider = withRetry(port, provider, {
      provider: name,
      budgetMs: settings.budgetMs,
      retries: settings.retries,
      baseDelayMs: settings.retryBaseDelayMs,
      minAttemptMs: settings.minAttemptMs,
      now,
      sleep,
      random,
    });
    provider = withCircuitBreaker(port, provider, { provider: name, breaker: breakerSet[name] });
    if (cache) {
      provider = withCache(port, provider, {
        provider: name,
        cache,
        keyOf,
        staleKeyOf,
        ttlMs: settings.ttlMs[name],
        now,
      });
    }
    return assertImplements(port, provider);
  };

  return {
    weatherProvider: resilient('weather'),
    airQualityProvider: resilient('airQuality'),
    medicalFacilityProvider: resilient('medical'),
  };
};

/**
 * SAFETY_CACHE_TABLE_NAME이 있으면 DynamoDB 캐시를 쓴다. 없으면(로컬, 테이블이 아직 없는 production)
 * 캐시 없이 기한·재시도·차단만 적용한다.
 */
const createSafetyCache = (env) => {
  const tableName = env.SAFETY_CACHE_TABLE_NAME && env.SAFETY_CACHE_TABLE_NAME.trim();
  if (!tableName) return null;
  const { docClient } = require('../../src/config/dynamodb');
  return new DynamoSafetyCache({ client: docClient, tableName });
};

/** @param {NodeJS.ProcessEnv} env */
const createSafetyProviders = (env = process.env) =>
  buildSafetyProviders(
    {
      weather: new KmaAdapter({ authKey: env.KMA_API_KEY }),
      airQuality: new OpenMeteoAdapter(),
      medical: new NmcAdapter({
        endpoint: env.NMC_HOSPITAL_ENDPOINT,
        serviceKey: env.NMC_HOSPITAL_KEY,
      }),
    },
    { cache: createSafetyCache(env) },
  );

module.exports = {
  createSafetyProviders,
  buildSafetyProviders,
  newBreakers,
  resetCircuitBreakers,
  SETTINGS,
};
