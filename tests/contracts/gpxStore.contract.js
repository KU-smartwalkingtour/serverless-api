/**
 * GpxStore 포트 계약 (PORT_CONTRACTS.md 1절).
 *
 * 포트:
 *   getCoordinates(courseId) → Array<{ lat: number, lon: number }> | null
 *
 * 저장 형식(GPX)의 파싱과 검사는 어댑터가 맡는다. 기존 API 응답 모양으로 바꾸는 일(반올림 등)은
 * 유스케이스가 맡으므로 이 계약은 좌표 값과 순서만 확인한다.
 * 없는 코스는 null이다(AS-IS: S3 NoSuchKey → null → 404).
 *
 * 하네스: makeHarness({ files }) → { store, cleanup? }
 *   files { [courseId]: string } 코스별 GPX 원문. 하네스가 저장소(S3 등)에 미리 넣는다.
 */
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
          seoultrail_1: gpx([
            [
              [37.6872, 127.0464],
              [37.688012, 127.047123],
              [37.689145, 127.048234],
            ],
          ]),
        },
      });

      await expect(store.getCoordinates('seoultrail_1')).resolves.toEqual([
        { lat: 37.6872, lon: 127.0464 },
        { lat: 37.688012, lon: 127.047123 },
        { lat: 37.689145, lon: 127.048234 },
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

    test.each([
      [
        '위도 범위 초과',
        gpx([
          [
            [91, 0],
            [1, 1],
          ],
        ]),
      ],
      [
        '경도 범위 초과',
        gpx([
          [
            [1, 1],
            [0, -181],
          ],
        ]),
      ],
      ['XML이 아닌 내용', 'this is not gpx'],
      ['좌표가 하나도 없는 GPX', gpx([])],
    ])(
      '저장 형식은 어댑터에서 검사: %s는 DataIntegrityError로 거부한다',
      async (_label, content) => {
        const { store } = await setup({ files: { broken: content } });

        await expect(store.getCoordinates('broken')).rejects.toMatchObject({
          name: 'DataIntegrityError',
        });
      },
    );
  });
}

module.exports = { describeGpxStoreContract, gpx };
