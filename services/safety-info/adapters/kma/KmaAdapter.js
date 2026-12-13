const axios = require('axios');
const { ERROR_CODES } = require('../../../../src/utils/error');
const { logger } = require('../../../../src/utils/logger');
const { ProviderUnavailable } = require('../../ports/ProviderUnavailable');
const { requestConfig } = require('../requestOptions');
const { toKmaGrid } = require('./grid');

/**
 * 기상청 API허브 초단기예보 어댑터 (WeatherProvider).
 * 좌표를 격자(nx, ny)로 바꾼 뒤 초단기예보를 받아 시각별 ForecastSlot으로 번역한다.
 * 기존 src/utils/weather.js의 getNxNy, getWeatherSummary를 옮겼다.
 * #143: 격자 변환은 기상청 API를 부르지 않고 코드 안에서 계산한다(grid.js). 외부 호출은 예보 조회 1번이다.
 */

const FORECAST_URL =
  'https://apihub.kma.go.kr/api/typ02/openApi/VilageFcstInfoService_2.0/getUltraSrtFcst';

const KST_OFFSET_MS = 9 * 60 * 60 * 1000;
// 초단기예보는 매시 30분에 생성되어 45분 이후 제공된다
const FORECAST_DELAY_MINUTES = 45;

/** 기상청 카테고리 코드 → 내부 모델 필드 */
const CATEGORY_TO_FIELD = {
  T1H: 'temperature',
  REH: 'humidity',
  RN1: 'precipitation',
  PTY: 'precipitationType',
  SKY: 'skyCondition',
  LGT: 'lightning',
  WSD: 'windSpeed',
  VEC: 'windDirection',
  UUU: 'windEastward',
  VVV: 'windNorthward',
};

/** 지금 받을 수 있는 가장 최근 발표 시각 (KST) */
const forecastBaseTime = (now = new Date()) => {
  const kstNow = new Date(now.getTime() + KST_OFFSET_MS);
  if (kstNow.getUTCMinutes() < FORECAST_DELAY_MINUTES) {
    kstNow.setUTCHours(kstNow.getUTCHours() - 1);
  }
  const year = kstNow.getUTCFullYear();
  const month = String(kstNow.getUTCMonth() + 1).padStart(2, '0');
  const day = String(kstNow.getUTCDate()).padStart(2, '0');
  const hours = String(kstNow.getUTCHours()).padStart(2, '0');
  return { base_date: `${year}${month}${day}`, base_time: `${hours}00` };
};

const unavailable = (code, statusCode, details, cause) =>
  new ProviderUnavailable('weather', { code, statusCode, details, cause });

/**
 * 예보 항목 목록을 시각별 ForecastSlot으로 묶는다. 모르는 카테고리는 버린다.
 * @returns {import('../../ports').ForecastSlot[]}
 */
const toForecastSlots = (items) => {
  const byTime = items.reduce((acc, { fcstTime, category, fcstValue }) => {
    if (!acc[fcstTime]) acc[fcstTime] = { time: fcstTime };
    const field = CATEGORY_TO_FIELD[category];
    if (field) acc[fcstTime][field] = fcstValue;
    return acc;
  }, {});
  return Object.values(byTime).sort((a, b) => a.time.localeCompare(b.time));
};

class KmaAdapter {
  /**
   * @param {{ authKey?: string, http?: { get: Function }, now?: () => Date }} options
   */
  constructor({ authKey, http = axios, now = () => new Date() } = {}) {
    this.authKey = authKey;
    this.http = http;
    this.now = now;
  }

  /**
   * 예보 조회 한 번이 요청 기한(options.deadlineAt)을 쓴다.
   * @param {import('../../ports').Location} location
   * @param {import('../../ports').ProviderCallOptions} [options]
   * @returns {Promise<import('../../ports').ForecastSlot[]>}
   */
  async getForecast({ lon, lat }, options = {}) {
    const { nx, ny } = this.toGrid(lon, lat);
    const { base_date, base_time } = forecastBaseTime(this.now());
    logger.debug(`API params: base_date=${base_date}, base_time=${base_time}`);

    const params = {
      pageNo: 1,
      numOfRows: 1000,
      dataType: 'JSON',
      base_date,
      base_time,
      nx,
      ny,
      authKey: this.authKey,
    };

    const config = requestConfig('weather', params, options);
    try {
      const response = await this.http.get(FORECAST_URL, config);

      if (!response.data?.response?.header) {
        throw unavailable(ERROR_CODES.WEATHER_API_ERROR, 500, {
          message: 'Invalid response format from Weather API',
        });
      }

      const { header, body } = response.data.response;
      if (header.resultCode !== '00') {
        throw unavailable(ERROR_CODES.WEATHER_API_ERROR, 400, {
          message: `Weather API error: ${header.resultMsg}`,
        });
      }

      const slots = toForecastSlots(body.items.item);
      logger.debug(`Fetched ${slots.length} forecast time slots`);
      return slots;
    } catch (error) {
      if (ProviderUnavailable.is(error)) throw error;
      logger.error(`Weather summary error: ${error.message}`);
      throw unavailable(
        ERROR_CODES.WEATHER_API_ERROR,
        500,
        { message: 'Failed to fetch weather summary' },
        error,
      );
    }
  }

  /** WGS84 좌표 → 기상청 격자. 외부 호출 없이 계산한다(#143). */
  toGrid(lon, lat) {
    if (!this.authKey) {
      // 설정 누락은 외부 장애가 아니다. reason 'config'이면 HTTP 경계가 503으로 바꾸지 않는다(#64).
      throw new ProviderUnavailable('weather', {
        code: ERROR_CODES.KMA_API_ERROR,
        statusCode: 500,
        details: { reason: 'KMA_API_KEY environment variable is not configured' },
        reason: 'config',
      });
    }
    const grid = toKmaGrid(lon, lat);
    if (!grid) {
      // 전에는 격자 API가 해석할 수 없는 응답을 줘 같은 오류(KMA_API_ERROR 500)가 났다.
      throw unavailable(ERROR_CODES.KMA_API_ERROR, 500, {
        message: 'Invalid coordinates for KMA grid conversion',
      });
    }
    logger.debug(`Converted coords to grid: nx=${grid.nx}, ny=${grid.ny}`);
    return grid;
  }
}

module.exports = { KmaAdapter, forecastBaseTime, toForecastSlots, CATEGORY_TO_FIELD };
