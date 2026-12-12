/**
 * GpxStore 포트 계약 (PORT_CONTRACTS.md 1절).
 *
 * 포트:
 *   getCoordinates(courseId) → Array<{ lat: number, lon: number }> | null
 *
 * #115 기존 API와 같은 정밀도와 순서를 유지한다.
 * 없는 코스는 null이다(AS-IS: S3 NoSuchKey → null → 404).
 * #45 유한하지 않거나 위도 ±90도, 경도 ±180도를 벗어난 좌표가 하나라도 있으면 반올림 전에 검사해
 * 경로 전체를 DataIntegrityError로 거부한다. 빈 경로와 XML이 아닌 입력은 기존 파서와 같은 결과다.
 *
 * 하네스: makeHarness({ files }) → { store, cleanup? }
 *   files { [courseId]: string } 코스별 GPX 원문. 하네스가 저장소(S3 등)에 미리 넣는다.
 */
const { gpxXml } = require('../fixtures/courses');
const { getCoordinatesFromGpx } = require('../../src/utils/course/course-gpx');
const { DataIntegrityError } = require('data-access/shared/errors');
const { useHarness } = require('./support/contract');

const gpx = (segments) => `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="contract-test" xmlns="http://www.topografix.com/GPX/1/1">
  <trk>
    <name>contract</name>
${segments
  .map(
    (points) =>
      `    <trkseg>\n${points
        .map(([lat, lon]) => `      <trkpt lat="${lat}" lon="${lon}"></trkpt>`)
        .join('\n')}\n    </trkseg>`,
  )
  .join('\n')}
  </trk>
</gpx>
`;

function describeGpxStoreContract(name, makeHarness) {
  describe(`GpxStore 계약: ${name}`, () => {
    const setup = useHarness(makeHarness);

    test('저장 형식은 어댑터에서 파싱: GPX를 순서대로 { lat, lon } 좌표 목록으로 바꾼다', async () => {
      const { store } = await setup({
        files: {
          seoultrail_1: gpxXml,
        },
      });

      await expect(store.getCoordinates('seoultrail_1')).resolves.toEqual([
        { lat: 37.6872, lon: 127.0464 },
        { lat: 37.688012, lon: 127.047123 },
        { lat: 37.689146, lon: 127.048235 },
      ]);
    });

    test('저장 형식은 어댑터에서 파싱: 여러 구간(trkseg)의 좌표를 순서대로 이어 붙인다', async () => {
      const { store } = await setup({
        files: {
          two_segments: gpx([
            [
              [37.1, 127.1],
              [37.2, 127.2],
            ],
            [
              [37.3, 127.3],
              [37.4, 127.4],
            ],
          ]),
        },
      });

      const coordinates = await store.getCoordinates('two_segments');

      expect(coordinates).toEqual([
        { lat: 37.1, lon: 127.1 },
        { lat: 37.2, lon: 127.2 },
        { lat: 37.3, lon: 127.3 },
        { lat: 37.4, lon: 127.4 },
      ]);
    });

    test('없는 코스는 null을 반환한다', async () => {
      const { store } = await setup({ files: {} });

      await expect(store.getCoordinates('no_such_course')).resolves.toBeNull();
    });

    test('반올림은 소수점 여섯 자리이고 경계값 ±90도, ±180도는 유효하다', async () => {
      const { store } = await setup({
        files: {
          edge: gpx([
            [
              [90, 180],
              [-90, -180],
              [37.12345649, 127.12345651],
            ],
          ]),
        },
      });

      await expect(store.getCoordinates('edge')).resolves.toEqual([
        { lat: 90, lon: 180 },
        { lat: -90, lon: -180 },
        { lat: 37.123456, lon: 127.123457 },
      ]);
    });

    test.each([
      [
        '위도 범위 초과',
        [
          [
            [37.1, 127.1],
            [91, 0],
            [37.2, 127.2],
          ],
        ],
      ],
      [
        '위도 음수 범위 초과',
        [
          [
            [-90.5, 0],
            [37.1, 127.1],
          ],
        ],
      ],
      [
        '경도 범위 초과',
        [
          [
            [1, 1],
            [2, 2],
          ],
          [
            [3, 3],
            [0, -181],
          ],
        ],
      ],
      [
        '반올림하면 경계 안이 되는 위도',
        [
          [
            [90.0000004, 0],
            [37.1, 127.1],
          ],
        ],
      ],
      [
        '반올림하면 경계 안이 되는 경도',
        [
          [
            [37.1, 127.1],
            [0, 180.0000001],
          ],
        ],
      ],
      [
        '유한하지 않은 위도',
        [
          [
            [37.1, 127.1],
            ['Infinity', 127.2],
          ],
        ],
      ],
      [
        '유한하지 않은 경도',
        [
          [
            [37.1, '-Infinity'],
            [37.2, 127.2],
          ],
        ],
      ],
    ])(
      '%s 좌표가 있으면 경로 전체를 거부하고 파일 부재(null)와 구분한다',
      async (_label, segments) => {
        const { store } = await setup({ files: { broken: gpx(segments) } });

        await expect(store.getCoordinates('broken')).rejects.toBeInstanceOf(DataIntegrityError);
      },
    );

    const wrap = (body) =>
      `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" xmlns="http://www.topografix.com/GPX/1/1">\n${body}\n</gpx>\n`;

    test.each([
      [
        '숫자가 아닌 위도(중간점)',
        gpx([
          [
            [37.1, 127.1],
            ['abc', 127.2],
            [37.3, 127.3],
          ],
        ]),
      ],
      [
        '일부만 숫자인 경도(중간점)',
        gpx([
          [
            [37.1, 127.1],
            [37.2, '127.2x'],
            [37.3, 127.3],
          ],
        ]),
      ],
      [
        '빈 위도 속성',
        gpx([
          [
            [37.1, 127.1],
            ['', 127.2],
          ],
        ]),
      ],
      [
        'NaN 경도',
        gpx([
          [
            [37.1, 127.1],
            [37.2, 'NaN'],
          ],
        ]),
      ],
      [
        'lat 속성이 없는 중간점',
        wrap(
          '<trk><trkseg><trkpt lat="37.1" lon="127.1"/><trkpt lon="127.2"/><trkpt lat="37.3" lon="127.3"/></trkseg></trk>',
        ),
      ],
      [
        '숫자가 아닌 경로점(rtept)',
        wrap('<rte><rtept lat="37.1" lon="127.1"/><rtept lat="37.2" lon="east"/></rte>'),
      ],
      [
        '숫자가 아닌 웨이포인트(wpt)',
        wrap(
          '<wpt lat="north" lon="127.0"/><trk><trkseg><trkpt lat="37.1" lon="127.1"/><trkpt lat="37.2" lon="127.2"/></trkseg></trk>',
        ),
      ],
    ])('%s가 있으면 해당 점만 버리지 않고 경로 전체를 거부한다', async (_label, content) => {
      const { store } = await setup({ files: { broken: content } });

      await expect(store.getCoordinates('broken')).rejects.toBeInstanceOf(DataIntegrityError);
    });

    test('경로점(rtept)과 웨이포인트(wpt)가 정상이면 기존 파서와 같은 결과를 반환한다', async () => {
      const content = wrap(
        '<wpt lat="37.5" lon="127.5"/><rte><rtept lat="37.1" lon="127.1"/><rtept lat="37.2" lon="127.2"/></rte>',
      );
      const { store } = await setup({ files: { mixed: content } });

      const coordinates = await store.getCoordinates('mixed');
      expect(coordinates).toHaveLength(3);
      expect(coordinates).toEqual(await getCoordinatesFromGpx(content));
    });

    test.each([
      ['XML이 아닌 내용', 'this is not gpx'],
      ['좌표가 하나도 없는 GPX', gpx([])],
    ])('%s은 기존 GPX 파서와 같은 결과를 반환한다', async (_label, content) => {
      const { store } = await setup({ files: { odd: content } });

      expect(await store.getCoordinates('odd')).toEqual(await getCoordinatesFromGpx(content));
    });
  });
}

module.exports = { describeGpxStoreContract, gpx };
