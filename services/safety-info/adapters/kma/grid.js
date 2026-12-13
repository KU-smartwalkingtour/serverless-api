/**
 * #143: WGS84 좌표 → 기상청 동네예보 격자(nx, ny). 기상청이 공개한 Lambert Conformal Conic 변환식이다
 * (격자 5km, 표준위도 30°·60°, 기준점 126°E·38°N → (43, 136)).
 * 전에는 기상청 격자 변환 API(nph-dfs_xy_lonlat)를 불렀다. 그 호출은 예보 조회와 같은 3초 기한을 나눠 썼고,
 * #70 실측에서 날씨 실패의 원인 후보였다. 계산 결과는 그 API의 응답과 같다(테스트 참고).
 */
const RE = 6371.00877; // 지구 반경(km)
const GRID = 5.0; // 격자 간격(km)
const SLAT1 = 30.0; // 표준위도 1
const SLAT2 = 60.0; // 표준위도 2
const OLON = 126.0; // 기준점 경도
const OLAT = 38.0; // 기준점 위도
const XO = 43; // 기준점 X 격자
const YO = 136; // 기준점 Y 격자

const DEG = Math.PI / 180;
const re = RE / GRID;
const slat1 = SLAT1 * DEG;
const slat2 = SLAT2 * DEG;
const olon = OLON * DEG;
const olat = OLAT * DEG;

const quarter = (lat) => Math.tan(Math.PI * 0.25 + lat * 0.5);
const sn = Math.log(Math.cos(slat1) / Math.cos(slat2)) / Math.log(quarter(slat2) / quarter(slat1));
const sf = (Math.pow(quarter(slat1), sn) * Math.cos(slat1)) / sn;
const ro = (re * sf) / Math.pow(quarter(olat), sn);

/**
 * @param {number|string} lon
 * @param {number|string} lat
 * @returns {{ nx: number, ny: number } | null} 숫자가 아니거나 위도가 ±90°를 벗어나면 null
 */
const toKmaGrid = (lon, lat) => {
  const lo = Number(lon);
  const la = Number(lat);
  if (!Number.isFinite(lo) || !Number.isFinite(la) || Math.abs(la) >= 90) return null;

  const ra = (re * sf) / Math.pow(quarter(la * DEG), sn);
  let theta = lo * DEG - olon;
  if (theta > Math.PI) theta -= 2 * Math.PI;
  if (theta < -Math.PI) theta += 2 * Math.PI;
  theta *= sn;

  return {
    nx: Math.floor(ra * Math.sin(theta) + XO + 0.5),
    ny: Math.floor(ro - ra * Math.cos(theta) + YO + 0.5),
  };
};

module.exports = { toKmaGrid };
