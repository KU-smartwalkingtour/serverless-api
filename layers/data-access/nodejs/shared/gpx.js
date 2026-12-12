/**
 * #45 GpxStore 구현들이 함께 쓰는 경계 검사. 파서는 함수 번들에서 주입한다(Layer에는 GPX 라이브러리가 없다).
 * 파싱 실패나 범위를 벗어난 좌표는 DataIntegrityError로 바꿔 파일 부재(null)와 구분한다.
 */
const { DataIntegrityError } = require('./errors');

const inRange = (value, limit) => Number.isFinite(value) && value >= -limit && value <= limit;
const isPoint = (point) => inRange(point?.lat, 90) && inRange(point?.lon, 180);

function requireParse(name, parse) {
  if (typeof parse !== 'function') throw new TypeError(`${name} requires parse(content)`);
  return parse;
}

/**
 * @param {(content:string) => Array<{lat:number, lon:number}>} parse
 * @param {string} courseId
 * @param {string} content 비어 있지 않은 GPX 원문
 */
async function parseCoordinates(parse, courseId, content) {
  let points;
  try {
    points = await parse(content);
  } catch (error) {
    throw new DataIntegrityError(`GPX를 좌표로 바꿀 수 없다: courseId=${courseId}`, {
      cause: error,
    });
  }
  if (!Array.isArray(points) || !points.every(isPoint)) {
    throw new DataIntegrityError(`GPX 좌표가 계약을 어겼다: courseId=${courseId}`);
  }
  return points.map(({ lat, lon }) => ({ lat, lon }));
}

module.exports = { parseCoordinates, requireParse };
