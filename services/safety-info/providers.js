const { assertImplements } = require('./ports');
const { KmaAdapter } = require('./adapters/kma/KmaAdapter');
const { OpenMeteoAdapter } = require('./adapters/open-meteo/OpenMeteoAdapter');
const { NmcAdapter } = require('./adapters/nmc/NmcAdapter');

/**
 * safety-info의 Provider 조립 (Composition Root의 외부 정보 부분).
 *
 * 제공자를 바꾸려면 어댑터를 하나 추가하고 아래 해당 줄만 바꾼다(QR1.2, OCP).
 * 유스케이스, 응답 형식, 핸들러는 바뀌지 않는다.
 * #63의 래퍼(캐시 → Circuit Breaker → 재시도 → 기한)도 여기서 어댑터를 감싸 조립한다.
 *
 * @param {NodeJS.ProcessEnv} env
 */
const createSafetyProviders = (env = process.env) => ({
  weatherProvider: assertImplements(
    'WeatherProvider',
    new KmaAdapter({ authKey: env.KMA_API_KEY }),
  ),
  airQualityProvider: assertImplements('AirQualityProvider', new OpenMeteoAdapter()),
  medicalFacilityProvider: assertImplements(
    'MedicalFacilityProvider',
    new NmcAdapter({
      endpoint: env.NMC_HOSPITAL_ENDPOINT,
      serviceKey: env.NMC_HOSPITAL_KEY,
    }),
  ),
});

module.exports = { createSafetyProviders };
