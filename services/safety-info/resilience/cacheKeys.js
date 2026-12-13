const { forecastBaseTime } = require('../adapters/kma/KmaAdapter');

/**
 * 캐시 키. 정보 종류마다 "같은 답이 나오는 범위"를 키로 삼는다(P4 2절).
 * 키에 버전(v1)을 넣어 저장 모양이 바뀌면 옛 항목을 읽지 않게 한다.
 */

const KST_OFFSET_MS = 9 * 60 * 60 * 1000;
// DynamoDB 파티션 키는 2048바이트까지다. 그보다 훨씬 짧게 자른다.
const MAX_KEY_LENGTH = 512;

/** 좌표를 소수 둘째 자리(약 1 km)로 묶는다. 기상청 격자(5 km)보다 촘촘하다. */
const cell = ({ lat, lon }) => {
  const la = Number(lat);
  const lo = Number(lon);
  if (!Number.isFinite(la) || !Number.isFinite(lo)) return null;
  return `${la.toFixed(2)}:${lo.toFixed(2)}`;
};

const kstHour = (nowMs) => new Date(nowMs + KST_OFFSET_MS).toISOString().slice(0, 13); // 2026-12-10T21

const limit = (key) => (key && key.length <= MAX_KEY_LENGTH ? key : null);

/**
 * 날씨: 좌표 칸 + 기상청 발표 시각. 격자(nx, ny)는 #143부터 로컬 계산이지만, 키 형식을 바꾸면 기존 캐시와 stale 키가 어긋나므로 좌표 칸을 그대로 쓴다.
 * 그래야 캐시 적중 때 외부 호출이 0번이다.
 */
const weatherKey = (location, nowMs) => {
  const c = cell(location);
  if (!c) return null;
  const { base_date, base_time } = forecastBaseTime(new Date(nowMs));
  return limit(`weather:v1:${c}:${base_date}${base_time}`);
};

/** 대기질: 좌표 칸 + KST 시각(시간 단위) */
const airQualityKey = (location, nowMs) => {
  const c = cell(location);
  return c ? limit(`airquality:v1:${c}:${kstHour(nowMs)}`) : null;
};

/**
 * stale 키(#64, D16): 시각 칸이 없는 "그 위치의 마지막 값". 외부가 실패하면 여기서 꺼내 stale로 준다.
 * 날씨·대기질 키는 시각 칸이 바뀌면 달라지므로, 같은 키만으로는 지난 시각의 값을 찾을 수 없다.
 */
const weatherStaleKey = (location) => {
  const c = cell(location);
  return c ? limit(`weather:v1:${c}:latest`) : null;
};

const airQualityStaleKey = (location) => {
  const c = cell(location);
  return c ? limit(`airquality:v1:${c}:latest`) : null;
};

/** 의료시설: 검색 조건 전체(키 순서 고정). 지역 단위 조건이 대부분이다. 시각 칸이 없어 stale 키도 같다. */
const medicalKey = (query) => {
  const entries = Object.entries(query || {})
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  if (entries.length === 0) return null;
  return limit(`medical:v1:${JSON.stringify(entries)}`);
};

module.exports = {
  weatherKey,
  airQualityKey,
  medicalKey,
  weatherStaleKey,
  airQualityStaleKey,
  MAX_KEY_LENGTH,
};
