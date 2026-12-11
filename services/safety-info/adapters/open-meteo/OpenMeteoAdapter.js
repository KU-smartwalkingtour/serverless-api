const axios = require('axios');
const { ERROR_CODES } = require('../../../../src/utils/error');
const { logger } = require('../../../../src/utils/logger');
const { ProviderUnavailable } = require('../../ports/ProviderUnavailable');
const { requestConfig } = require('../requestOptions');

/**
 * Open-Meteo 대기질 어댑터 (AirQualityProvider).
 * 시간별 응답의 첫 시각을 현재 대기질로 쓰고, 가스 농도를 μg/m³에서 ppm으로 바꾼다.
 * 기존 src/utils/weather.js의 getAirQualitySummary를 옮겼다.
 */

const URL = 'https://air-quality-api.open-meteo.com/v1/air-quality';
const HOURLY = 'pm10,pm2_5,carbon_monoxide,nitrogen_dioxide,sulphur_dioxide,ozone,european_aqi';
const SOURCE = 'Open-Meteo (Units Converted)';

/** 25°C, 1기압 기준 μg/m³ → ppm 환산 계수 */
const PPM_FACTORS = { CO: 1150, NO2: 1880, O3: 1960, SO2: 2620 };

const toPpm = (ugM3, gas) => {
  if (ugM3 === null || ugM3 === undefined) return null;
  const factor = PPM_FACTORS[gas];
  if (!factor) {
    logger.warn(`Unknown gas type: ${gas}`);
    return null;
  }
  return ugM3 / factor;
};

/** 값이 null이면 null, 아니면 ppm으로 바꿔 소수 digits자리로 자른다 */
const ppm = (ugM3, gas, digits) =>
  ugM3 !== null ? parseFloat(toPpm(ugM3, gas).toFixed(digits)) : null;

class OpenMeteoAdapter {
  /** @param {{ http?: { get: Function } }} options */
  constructor({ http = axios } = {}) {
    this.http = http;
  }

  /**
   * @param {import('../../ports').Location} location
   * @param {import('../../ports').ProviderCallOptions} [options]
   * @returns {Promise<import('../../ports').AirQuality|null>}
   */
  async getCurrent({ lon, lat }, options = {}) {
    const config = requestConfig(
      'airQuality',
      { latitude: lat, longitude: lon, hourly: HOURLY, timezone: 'Asia/Seoul' },
      options,
    );
    try {
      const response = await this.http.get(URL, config);

      const hourly = response.data?.hourly;
      if (!response.data || !hourly) {
        logger.warn(`No air quality data from Open-Meteo for (${lon}, ${lat})`);
        return null;
      }
      if (!hourly.time || hourly.time.length === 0) {
        logger.warn(`Open-Meteo returned empty data for (${lon}, ${lat})`);
        return null;
      }

      const i = 0;
      /** @type {import('../../ports').AirQuality} */
      const airQuality = {
        observedAt: hourly.time[i],
        pm10: hourly.pm10[i],
        pm25: hourly.pm2_5[i],
        o3: ppm(hourly.ozone[i], 'O3', 4),
        no2: ppm(hourly.nitrogen_dioxide[i], 'NO2', 4),
        co: ppm(hourly.carbon_monoxide[i], 'CO', 2),
        so2: ppm(hourly.sulphur_dioxide[i], 'SO2', 4),
        grade: hourly.european_aqi[i],
        index: null,
        source: SOURCE,
      };

      logger.debug(`Fetched air quality from Open-Meteo for (${lon}, ${lat})`);
      return airQuality;
    } catch (error) {
      let message;
      let statusCode = 500;
      if (error.response) {
        message = `Open-Meteo API Error: ${error.response.data?.reason || error.message}`;
        statusCode = error.response.status;
      } else {
        message = error.message;
      }
      logger.error(message, { error: error.message });
      throw new ProviderUnavailable('airQuality', {
        code: ERROR_CODES.AIRKOREA_API_ERROR,
        statusCode,
        details: { message },
        cause: error,
      });
    }
  }
}

module.exports = { OpenMeteoAdapter, toPpm };
