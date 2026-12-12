// API 스냅샷 테스트용 고정 데이터. 실제 운영 데이터·실제 외부 API 응답이 아니라 모양만 흉내 낸다.
const bcrypt = require('bcryptjs');

const { COURSE_ID, courseItem, gpxXml } = require('./courses');

// ---------------------------------------------------------------------------
// COURSE_DATA
// ---------------------------------------------------------------------------

// 서비스가 항목을 고치므로(정렬, MedicalFacility 삭제) 매번 새 객체를 돌려준다.
const courseList = () => [
  {
    course_id: 'durunubi_101',
    course_name: '해파랑길 1코스',
    provider: 'durunubi',
    course_length: 17.5,
    course_duration: 360,
    course_difficulty: '중',
    start_lat: 35.0975,
    start_lon: 129.1234,
    thumbnail_url: 'https://example.com/durunubi_101.jpg',
  },
  courseItem(),
  {
    course_id: 'seoultrail_8',
    course_name: '북한산코스',
    provider: 'seoultrail',
    course_length: 34.5,
    course_duration: 1140,
    course_difficulty: '하',
    start_lat: 37.6106,
    start_lon: 126.9341,
    thumbnail_url: 'https://example.com/seoultrail_8.jpg',
  },
];

// ---------------------------------------------------------------------------
// USER / AUTH_DATA / USER_COURSE
// ---------------------------------------------------------------------------

const USER_EMAIL = 'walker@example.com';
const COGNITO_SUB = '00000000-0000-4000-8000-000000000001';

const userInfoItem = (userId) => ({
  user_id: userId,
  sort_key: 'USER_INFO_ITEM',
  email: USER_EMAIL,
  nickname: '산책러',
  is_active: true,
  created_at: '2026-11-01T00:00:00.000Z',
  updated_at: '2026-11-01T00:00:00.000Z',
  deleted_at: null,
  language: 'ko',
  distance_unit: 'km',
  is_dark_mode_enabled: false,
  allow_location_storage: true,
});

const CURRENT_PASSWORD = 'current-password-1';
// cost 4: 테스트 속도용. 해시 값은 응답에 나오지 않는다.
const passwordItem = (userId) => ({
  user_id: userId,
  sort_key: 'PASSWORD_ITEM',
  password_hash: bcrypt.hashSync(CURRENT_PASSWORD, 4),
});

const activityItem = (userId) => ({
  user_id: userId,
  sort_key: 'USER_ACTIVITY_ITEM',
  total_walk_distance_km: 12.5,
  latitude: 37.5407,
  longitude: 127.0793,
  updated_at: '2026-11-30T09:00:00.000Z',
});

const savedLinks = (userId) => [
  {
    user_id: userId,
    sort_key: `SAVED#${COURSE_ID}`,
    course_id: COURSE_ID,
    saved_at: '2026-11-30T10:00:00.000Z',
  },
  {
    user_id: userId,
    sort_key: 'SAVED#seoultrail_8',
    course_id: 'seoultrail_8',
    saved_at: '2026-11-29T10:00:00.000Z',
  },
];

const recentLinks = (userId) => [
  {
    user_id: userId,
    sort_key: `RECENT#${COURSE_ID}`,
    course_id: COURSE_ID,
    viewed_at: '2026-11-28T08:00:00.000Z',
    updated_at: '2026-11-30T08:00:00.000Z',
  },
];

// ---------------------------------------------------------------------------
// Cognito
// ---------------------------------------------------------------------------

const authenticationResult = () => ({
  AccessToken: 'test-access-token',
  RefreshToken: 'test-refresh-token',
  IdToken: 'test-id-token',
  ExpiresIn: 3600,
  TokenType: 'Bearer',
});

// ---------------------------------------------------------------------------
// 외부 API (axios)
// ---------------------------------------------------------------------------

// 기상청 격자 변환 API(nph-dfs_xy_lonlat)는 텍스트를 돌려준다. 3번째 줄의 X, Y를 읽는다.
const kmaGridText =
  '#START7777\n#       LON,         LAT,     X,   Y\n  127.0793,   37.5407,    62,  126\n';

const kmaForecast = () => ({
  response: {
    header: { resultCode: '00', resultMsg: 'NORMAL_SERVICE' },
    body: {
      dataType: 'JSON',
      items: {
        item: [
          {
            category: 'T1H',
            fcstDate: '20261201',
            fcstTime: '1300',
            fcstValue: '4',
            nx: 62,
            ny: 126,
          },
          {
            category: 'REH',
            fcstDate: '20261201',
            fcstTime: '1300',
            fcstValue: '45',
            nx: 62,
            ny: 126,
          },
          {
            category: 'WSD',
            fcstDate: '20261201',
            fcstTime: '1300',
            fcstValue: '2.1',
            nx: 62,
            ny: 126,
          },
          {
            category: 'RN1',
            fcstDate: '20261201',
            fcstTime: '1300',
            fcstValue: '강수없음',
            nx: 62,
            ny: 126,
          },
          {
            category: 'SKY',
            fcstDate: '20261201',
            fcstTime: '1300',
            fcstValue: '1',
            nx: 62,
            ny: 126,
          },
          {
            category: 'PTY',
            fcstDate: '20261201',
            fcstTime: '1300',
            fcstValue: '0',
            nx: 62,
            ny: 126,
          },
          {
            category: 'T1H',
            fcstDate: '20261201',
            fcstTime: '1200',
            fcstValue: '3',
            nx: 62,
            ny: 126,
          },
          {
            category: 'REH',
            fcstDate: '20261201',
            fcstTime: '1200',
            fcstValue: '50',
            nx: 62,
            ny: 126,
          },
          {
            category: 'WSD',
            fcstDate: '20261201',
            fcstTime: '1200',
            fcstValue: '1.8',
            nx: 62,
            ny: 126,
          },
          {
            category: 'RN1',
            fcstDate: '20261201',
            fcstTime: '1200',
            fcstValue: '강수없음',
            nx: 62,
            ny: 126,
          },
          {
            category: 'SKY',
            fcstDate: '20261201',
            fcstTime: '1200',
            fcstValue: '3',
            nx: 62,
            ny: 126,
          },
          {
            category: 'PTY',
            fcstDate: '20261201',
            fcstTime: '1200',
            fcstValue: '0',
            nx: 62,
            ny: 126,
          },
        ],
      },
      pageNo: 1,
      numOfRows: 1000,
      totalCount: 12,
    },
  },
});

const openMeteoAirQuality = () => ({
  latitude: 37.54,
  longitude: 127.08,
  timezone: 'Asia/Seoul',
  hourly: {
    time: ['2026-12-01T12:00', '2026-12-01T13:00'],
    pm10: [35.2, 33.1],
    pm2_5: [18.4, 17.9],
    carbon_monoxide: [253, 248],
    nitrogen_dioxide: [21.6, 20.2],
    sulphur_dioxide: [3.4, 3.1],
    ozone: [58, 61],
    european_aqi: [42, 40],
  },
});

const nmcHospitals = () => ({
  response: {
    header: { resultCode: '00', resultMsg: 'NORMAL SERVICE.' },
    body: {
      items: {
        item: [
          {
            hpid: 'A0000001',
            dutyName: '테스트병원',
            dutyAddr: '서울특별시 광진구 테스트로 1',
            dutyTel1: '02-000-0000',
            dutyEryn: 1,
            wgs84Lat: 37.5407,
            wgs84Lon: 127.0793,
          },
          {
            hpid: 'A0000002',
            dutyName: '테스트약국',
            dutyAddr: '서울특별시 광진구 테스트로 2',
            dutyTel1: '02-000-0002',
            dutyEryn: 2,
            wgs84Lat: 37.5411,
            wgs84Lon: 127.0801,
          },
        ],
      },
      numOfRows: 10,
      pageNo: 1,
      totalCount: 2,
    },
  },
});

/**
 * axios.get 대체 구현. URL로 외부 API를 고르고, overrides로 응답을 바꾼다.
 * 등록하지 않은 URL은 실패시켜 실제 네트워크 호출이 생기지 않게 한다.
 */
const fakeExternalApis =
  (overrides = {}) =>
  async (url) => {
    const respond = (key, fallback) => {
      const value = key in overrides ? overrides[key] : fallback;
      if (value instanceof Error) throw value;
      return { status: 200, data: value };
    };
    if (url.includes('nph-dfs_xy_lonlat')) return respond('kmaGrid', kmaGridText);
    if (url.includes('getUltraSrtFcst')) return respond('kmaForecast', kmaForecast());
    if (url.includes('air-quality-api.open-meteo.com'))
      return respond('airQuality', openMeteoAirQuality());
    if (url.includes('/getHsptlMdcncListInfoInqire')) return respond('medical', nmcHospitals());
    throw new Error(`테스트에 등록하지 않은 외부 호출: ${url}`);
  };

module.exports = {
  COURSE_ID,
  courseItem,
  courseList,
  gpxXml,
  USER_EMAIL,
  COGNITO_SUB,
  CURRENT_PASSWORD,
  userInfoItem,
  passwordItem,
  activityItem,
  savedLinks,
  recentLinks,
  authenticationResult,
  kmaGridText,
  kmaForecast,
  openMeteoAirQuality,
  nmcHospitals,
  fakeExternalApis,
};
