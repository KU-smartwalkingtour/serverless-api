/** PORT_CONTRACTS.md 1절 · #115 */
/**
 * GpxStore의 가장 단순한 메모리 구현. GPX 원문을 메모리에 두고 읽을 때 파싱한다.
 * 파싱은 AS-IS(src/utils/course/course-gpx.js)와 같은 라이브러리(@tmcw/togeojson, @xmldom/xmldom)를 쓴다.
 */
const { gpx } = require('@tmcw/togeojson');
const { DOMParser } = require('@xmldom/xmldom');

const toPoint = ([lon, lat]) => ({
  lat: parseFloat(lat.toFixed(6)),
  lon: parseFloat(lon.toFixed(6)),
});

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

class InMemoryGpxStore {
  /** @param {{ files?: Record<string, string> }} options 코스 ID별 GPX 원문 */
  constructor({ files = {} } = {}) {
    this.files = new Map(Object.entries(files));
  }

  async getCoordinates(courseId) {
    const content = this.files.get(courseId);
    if (!content) return null;
    const doc = new DOMParser().parseFromString(content, 'text/xml');
    return gpx(doc).features.flatMap((feature) => pointsOf(feature.geometry));
  }
}

module.exports = { InMemoryGpxStore };
