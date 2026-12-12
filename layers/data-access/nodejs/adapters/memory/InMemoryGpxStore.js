/** PORT_CONTRACTS.md 1절 · #45 */
/**
 * GpxStore의 가장 단순한 메모리 구현. GPX 원문을 메모리에 두고 읽을 때 파싱한다.
 * 파서는 S3GpxStore와 같은 것을 주입한다(Layer에는 GPX 라이브러리가 없다).
 */
const { parseCoordinates, requireParse } = require('../../shared/gpx');

class InMemoryGpxStore {
  /**
   * @param {{ files?: Record<string, string>,
   *   parse?: (content:string) => Array<{lat:number, lon:number}> }} options
   *   files 코스 ID별 GPX 원문. 원문이 하나라도 있으면 parse가 필요하다.
   */
  constructor({ files = {}, parse } = {}) {
    this.files = new Map(Object.entries(files));
    this.parse = this.files.size ? requireParse('InMemoryGpxStore', parse) : parse;
  }

  async getCoordinates(courseId) {
    const content = this.files.get(courseId);
    if (!content) return null;
    return parseCoordinates(requireParse('InMemoryGpxStore', this.parse), courseId, content);
  }
}

module.exports = { InMemoryGpxStore };
