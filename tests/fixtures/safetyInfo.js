/**
 * 외부 정보(기상청, Open-Meteo, 국립중앙의료원) 원본 응답 예시.
 * 실제 API 문서의 응답 모양을 따르되 값은 테스트용이다. 실제 호출 결과가 아니다.
 */

const KMA_GRID_URL =
  'https://apihub.kma.go.kr/api/typ01/cgi-bin/url/nph-dfs_xy_lonlat';
const KMA_FCST_URL =
  'https://apihub.kma.go.kr/api/typ02/openApi/VilageFcstInfoService_2.0/getUltraSrtFcst';
const OPEN_METEO_URL = 'https://air-quality-api.open-meteo.com/v1/air-quality';
const NMC_ENDPOINT = 'https://nmc.example.test/HsptlAsembySearchService/';
const NMC_URL = 'https://nmc.example.test/HsptlAsembySearchService/getHsptlMdcncListInfoInqire';

// 격자 변환 API는 텍스트를 준다. 세 번째 줄이 "lon, lat, x, y"
const kmaGridText = [
  '#START7777',
  '#       LON,         LAT,     X,     Y',
  '  127.0770,     37.5410,    62,   126',
  '',
].join('\n');

const kmaItem = (fcstTime, category, fcstValue) => ({
  baseDate: '20261210',
  baseTime: '2030',
  category,
  fcstDate: '20261210',
  fcstTime,
  fcstValue,
  nx: 62,
  ny: 126,
});

// 기상청 응답 순서 그대로(카테고리별로 시각이 이어짐). 2100 시각에는 LGT가 없다.
const kmaFcstItems = [
  kmaItem('2200', 'LGT', '0'),
  kmaItem('2100', 'PTY', '0'),
  kmaItem('2200', 'PTY', '1'),
  kmaItem('2100', 'RN1', '강수없음'),
  kmaItem('2200', 'RN1', '1.0mm'),
  kmaItem('2100', 'SKY', '1'),
  kmaItem('2200', 'SKY', '4'),
  kmaItem('2100', 'T1H', '0'),
  kmaItem('2200', 'T1H', '-1'),
  kmaItem('2100', 'REH', '60'),
  kmaItem('2200', 'REH', '85'),
  kmaItem('2100', 'UUU', '-1.2'),
  kmaItem('2200', 'UUU', '0.8'),
  kmaItem('2100', 'VVV', '2.1'),
  kmaItem('2200', 'VVV', '-0.4'),
  kmaItem('2100', 'VEC', '330'),
  kmaItem('2200', 'VEC', '120'),
  kmaItem('2100', 'WSD', '2'),
  kmaItem('2200', 'WSD', '1'),
];

const kmaFcstOk = {
  response: {
    header: { resultCode: '00', resultMsg: 'NORMAL_SERVICE' },
    body: {
      dataType: 'JSON',
      items: { item: kmaFcstItems },
      pageNo: 1,
      numOfRows: 1000,
      totalCount: kmaFcstItems.length,
    },
  },
};

const kmaFcstNoData = {
  response: { header: { resultCode: '03', resultMsg: 'NO_DATA' } },
};

const openMeteoOk = {
  latitude: 37.55,
  longitude: 127.07,
  timezone: 'Asia/Seoul',
  hourly: {
    time: ['2026-12-10T00:00', '2026-12-10T01:00'],
    pm10: [31.4, 28],
    pm2_5: [18.2, 16],
    carbon_monoxide: [287, 250],
    nitrogen_dioxide: [41.5, 30],
    sulphur_dioxide: [6.1, 5],
    ozone: [22, 30],
    european_aqi: [2, 3],
  },
};

const openMeteoNoHourly = { latitude: 37.55, longitude: 127.07 };

const nmcItem = (n) => ({
  dutyAddr: `서울특별시 광진구 능동로 ${n}`,
  dutyDiv: 'B',
  dutyDivNam: '병원',
  dutyEmcls: 'G099',
  dutyEmclsName: '응급의료기관 이외',
  dutyEryn: 2,
  dutyName: `테스트병원${n}`,
  dutyTel1: `02-000-000${n}`,
  dutyTime1c: 1800,
  dutyTime1s: '0900',
  dutyTime6c: '1300',
  dutyTime6s: '0900',
  hpid: `A11000${n}`,
  postCdn1: 50,
  postCdn2: 29,
  rnum: n,
  wgs84Lat: 37.541 + n / 1000,
  wgs84Lon: 127.077 + n / 1000,
});

const nmcResponse = (items, resultCode = '00') => ({
  response: {
    header: {
      resultCode,
      resultMsg: resultCode === '00' ? 'NORMAL SERVICE.' : 'SERVICE ERROR',
    },
    body:
      items === undefined
        ? { items: '', numOfRows: 10, pageNo: 1, totalCount: 0 }
        : { items: { item: items }, numOfRows: 10, pageNo: 1, totalCount: 2 },
  },
});

module.exports = {
  KMA_GRID_URL,
  KMA_FCST_URL,
  OPEN_METEO_URL,
  NMC_ENDPOINT,
  NMC_URL,
  kmaGridText,
  kmaFcstItems,
  kmaFcstOk,
  kmaFcstNoData,
  openMeteoOk,
  openMeteoNoHourly,
  nmcItem,
  nmcResponse,
};
