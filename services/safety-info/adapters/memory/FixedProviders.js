/**
 * 고정 응답 Provider. 유스케이스 단위 테스트와 지연·실패 주입(#65)에 쓴다.
 * 실제 어댑터와 같은 포트 계약을 따른다: 내부 모델을 반환하고, 실패는 ProviderUnavailable로 던진다.
 *
 * 각 값은 내부 모델 자체이거나, 호출 인자를 받아 내부 모델을 돌려주는 함수다.
 * 함수가 던지면 그 오류가 그대로 전달된다. 받은 호출은 calls에 남는다.
 */

/** fixed가 함수면 (인자, 호출 옵션)으로 부른다. 옵션의 onStale로 캐시 래퍼의 stale 응답을 흉내 낼 수 있다. */
const answer = async (fixed, arg, options) =>
  typeof fixed === 'function' ? fixed(arg, options) : fixed;

class FixedWeatherProvider {
  /** @param {import('../../ports').ForecastSlot[] | Function} forecast */
  constructor(forecast = []) {
    this.forecast = forecast;
    this.calls = [];
  }

  async getForecast(location, options = {}) {
    this.calls.push(location);
    return answer(this.forecast, location, options);
  }
}

class FixedAirQualityProvider {
  /** @param {import('../../ports').AirQuality | null | Function} airQuality */
  constructor(airQuality = null) {
    this.airQuality = airQuality;
    this.calls = [];
  }

  async getCurrent(location, options = {}) {
    this.calls.push(location);
    return answer(this.airQuality, location, options);
  }
}

class FixedMedicalFacilityProvider {
  /** @param {import('../../ports').MedicalFacility[] | Function} facilities */
  constructor(facilities = []) {
    this.facilities = facilities;
    this.calls = [];
  }

  async search(query, options = {}) {
    this.calls.push(query);
    return answer(this.facilities, query, options);
  }
}

module.exports = {
  FixedWeatherProvider,
  FixedAirQualityProvider,
  FixedMedicalFacilityProvider,
};
