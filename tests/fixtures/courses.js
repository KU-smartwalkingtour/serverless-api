// 코스 조회 테스트용 고정 데이터. 실제 운영 데이터가 아니라 COURSE_DATA 항목 모양만 흉내 낸다.

const COURSE_ID = 'seoultrail_1';

const courseItem = () => ({
  course_id: COURSE_ID,
  course_name: '수락·불암산코스',
  provider: 'seoultrail',
  course_length: 18.6,
  course_duration: 510,
  course_difficulty: '상',
  start_lat: 37.6872,
  start_lon: 127.0464,
  thumbnail_url: 'https://example.com/seoultrail_1.jpg',
  MedicalFacility: {
    name: '테스트병원',
    address: '서울특별시 노원구 테스트로 1',
    tel_main: '02-000-0000',
    emergency_room_open: '1',
    tel_emergency: '02-000-0001',
    time_mon_start: '0900',
    time_mon_end: '1800',
  },
});

const gpxXml = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="test" xmlns="http://www.topografix.com/GPX/1/1">
  <trk>
    <name>seoultrail_1</name>
    <trkseg>
      <trkpt lat="37.6872001" lon="127.0464002"></trkpt>
      <trkpt lat="37.6880123" lon="127.0471234"></trkpt>
      <trkpt lat="37.6891456" lon="127.0482345"></trkpt>
    </trkseg>
  </trk>
</gpx>
`;

module.exports = { COURSE_ID, courseItem, gpxXml };
