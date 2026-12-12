/**
 * #45 GPX 원문을 좌표 목록으로 바꾸는 순수 파서. S3·메모리 GpxStore와 기존 course-gpx.js가 함께 쓴다.
 * data-access Layer에는 GPX 라이브러리가 없으므로 함수 번들에서 이 파서를 어댑터에 주입한다.
 *
 * - Point, LineString, MultiLineString 좌표를 원래 순서대로 이어 붙이고 소수점 여섯 자리로 반올림한다.
 * - 반올림 전에 좌표가 유한하고 위도 ±90도, 경도 ±180도 안인지 검사한다. 한 점이라도 어기면
 *   경로 전체를 InvalidGpxCoordinateError로 거부한다(일부만 반환하지 않는다).
 * - @tmcw/togeojson은 숫자로 읽을 수 없는 lat/lon 점을 조용히 버린다. 그래서 변환 전에 이미 파싱한 문서의
 *   trkpt·rtept·wpt 속성을 직접 검사해, 숫자가 아니거나 빠진 좌표가 중간에 있어도 경로 전체를 거부한다.
 * - 빈 경로, XML이 아닌 입력은 기존 파서와 같은 결과를 낸다.
 */
const { gpx } = require('@tmcw/togeojson');
const { DOMParser } = require('@xmldom/xmldom');

class InvalidGpxCoordinateError extends Error {
  constructor(message) {
    super(message);
    this.name = 'InvalidGpxCoordinateError';
  }
}

const round6 = (value) => parseFloat(value.toFixed(6));

const inRange = (value, limit) => Number.isFinite(value) && value >= -limit && value <= limit;

const POINT_TAGS = ['trkpt', 'rtept', 'wpt'];

// 빈 문자열과 '37.1abc'처럼 일부만 숫자인 값도 거부하도록 parseFloat가 아니라 Number로 읽는다.
const attributeNumber = (node, name) => {
  const raw = node.getAttribute(name);
  return raw == null || raw.trim() === '' ? NaN : Number(raw);
};

function assertPointAttributes(doc) {
  for (const tag of POINT_TAGS) {
    const nodes = doc.getElementsByTagName(tag);
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i];
      const lat = attributeNumber(node, 'lat');
      const lon = attributeNumber(node, 'lon');
      if (!inRange(lat, 90) || !inRange(lon, 180)) {
        throw new InvalidGpxCoordinateError(
          `GPX ${tag} 좌표가 잘못됐다: lat=${node.getAttribute('lat')}, lon=${node.getAttribute('lon')}`,
        );
      }
    }
  }
}

function toPoint(coord) {
  const [lon, lat] = coord;
  if (!inRange(lat, 90) || !inRange(lon, 180)) {
    throw new InvalidGpxCoordinateError(`GPX 좌표가 범위를 벗어났다: lat=${lat}, lon=${lon}`);
  }
  return { lat: round6(lat), lon: round6(lon) };
}

function pointsOf(geometry) {
  switch (geometry?.type) {
    case 'Point':
      return [toPoint(geometry.coordinates)];
    case 'LineString':
      return geometry.coordinates.map(toPoint);
    case 'MultiLineString':
      return geometry.coordinates.flatMap((line) => line.map(toPoint));
    default:
      return [];
  }
}

/**
 * @param {string} content GPX 원문
 * @returns {Array<{lat:number, lon:number}>}
 */
function parseGpxCoordinates(content) {
  const doc = new DOMParser().parseFromString(content, 'text/xml');
  assertPointAttributes(doc);
  return gpx(doc).features.flatMap((feature) => pointsOf(feature.geometry));
}

module.exports = { parseGpxCoordinates, InvalidGpxCoordinateError };
