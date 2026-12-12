/** PORT_CONTRACTS.md 1절 · #115 */
/**
 * GpxStore의 가장 단순한 메모리 구현. GPX 원문을 메모리에 두고 읽을 때 파싱·검사한다.
 * 파싱은 AS-IS(src/utils/course/course-gpx.js)와 같은 라이브러리(@tmcw/togeojson, @xmldom/xmldom)를 쓴다.
 */
const { gpx } = require('@tmcw/togeojson');
const { DOMParser } = require('@xmldom/xmldom');

const { DataIntegrityError } = require('../../shared/errors');

const toPoint = ([lon, lat]) => ({ lat, lon });

const pointsOf = (geometry) => {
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
};

const parseGpx = (courseId, content) => {
  const problems = [];
  const parser = new DOMParser({
    errorHandler: {
      warning: () => {},
      error: (message) => problems.push(message),
      fatalError: (message) => problems.push(message),
    },
  });
  const doc = parser.parseFromString(content, 'text/xml');
  if (problems.length > 0 || doc?.documentElement?.nodeName !== 'gpx') {
    throw new DataIntegrityError(`gpx ${courseId}: not a GPX document`);
  }
  const coordinates = gpx(doc).features.flatMap((feature) => pointsOf(feature.geometry));
  if (coordinates.length === 0) {
    throw new DataIntegrityError(`gpx ${courseId}: no track points`);
  }
  if (
    coordinates.some(
      ({ lat, lon }) =>
        !Number.isFinite(lat) || Math.abs(lat) > 90 || !Number.isFinite(lon) || Math.abs(lon) > 180,
    )
  ) {
    throw new DataIntegrityError(`gpx ${courseId}: invalid coordinates`);
  }
  return coordinates;
};

class InMemoryGpxStore {
  /** @param {{ files?: Record<string, string> }} options 코스 ID별 GPX 원문 */
  constructor({ files = {} } = {}) {
    this.files = new Map(Object.entries(files));
  }

  async getCoordinates(courseId) {
    const content = this.files.get(courseId);
    return content === undefined ? null : parseGpx(courseId, content);
  }
}

module.exports = { InMemoryGpxStore };
