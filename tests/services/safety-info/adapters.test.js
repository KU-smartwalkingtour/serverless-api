/**
 * #62: 외부 API 어댑터의 번역 테스트. http 클라이언트를 가짜로 주입한다(네트워크 없음).
 */
const {
  KmaAdapter,
  forecastBaseTime,
} = require('../../../services/safety-info/adapters/kma/KmaAdapter');
const {
  OpenMeteoAdapter,
} = require('../../../services/safety-info/adapters/open-meteo/OpenMeteoAdapter');
const { NmcAdapter } = require('../../../services/safety-info/adapters/nmc/NmcAdapter');
const { ProviderUnavailable } = require('../../../services/safety-info/ports/ProviderUnavailable');
const {
  toMedicalQuery,
  toMedicalFacilityResponse,
  toForecastResponse,
} = require('../../../services/safety-info/http/legacyFormat');
const f = require('../../fixtures/safetyInfo');
const { logger } = require('../../../src/utils/logger');

/** URL별로 응답하는 가짜 http 클라이언트 */
const fakeHttp = (routes) => {
  const calls = [];
  return {
    calls,
    get: async (url, config) => {
      calls.push({ url, params: config.params });
      const r = routes[url];
      if (r instanceof Error) throw r;
      return { status: 200, data: r };
    },
  };
};

const LOC = { lon: '127.077', lat: '37.541' };

describe('KmaAdapter', () => {
  const now = () => new Date('2026-12-10T12:30:00Z'); // KST 21:30

  test('기상청 카테고리를 내부 필드로 번역하고 시각순으로 묶는다', async () => {
    const http = fakeHttp({
      [f.KMA_FCST_URL]: f.kmaFcstOk,
    });
    const slots = await new KmaAdapter({ authKey: 'k', http, now }).getForecast(LOC);

    expect(slots.map((s) => s.time)).toEqual(['2100', '2200']);
    expect(slots[0]).toEqual({
      time: '2100',
      temperature: '0',
      humidity: '60',
      precipitation: '강수없음',
      precipitationType: '0',
      skyCondition: '1',
      windSpeed: '2',
      windDirection: '330',
      windEastward: '-1.2',
      windNorthward: '2.1',
    });
    expect(slots[1].lightning).toBe('0');
    // 내부 모델에 기상청 코드가 남지 않는다
    expect(Object.keys(slots[0]).some((k) => /^[A-Z0-9]{3}$/.test(k))).toBe(false);
    expect(http.calls).toHaveLength(1); // #143: 격자 변환은 외부 호출 없이 계산
    expect(http.calls[0].params).toMatchObject({ nx: 62, ny: 126, base_time: '2000' });
  });

  test('모르는 카테고리는 버린다', async () => {
    const items = [...f.kmaFcstItems, { fcstTime: '2100', category: 'XYZ', fcstValue: '9' }];
    const http = fakeHttp({
      [f.KMA_FCST_URL]: {
        response: { header: { resultCode: '00' }, body: { items: { item: items } } },
      },
    });
    const slots = await new KmaAdapter({ authKey: 'k', http, now }).getForecast(LOC);
    expect(slots[0]).not.toHaveProperty('XYZ');
  });

  test('공개 응답 형식으로 되돌리면 기존 키와 같다', async () => {
    const http = fakeHttp({
      [f.KMA_FCST_URL]: f.kmaFcstOk,
    });
    const slots = await new KmaAdapter({ authKey: 'k', http, now }).getForecast(LOC);
    const legacy = toForecastResponse(slots);
    expect(Object.keys(legacy[0]).sort()).toEqual(
      ['fcstTime', 'PTY', 'RN1', 'SKY', 'T1H', 'REH', 'UUU', 'VVV', 'VEC', 'WSD'].sort(),
    );
    expect(legacy[1].LGT).toBe('0');
  });

  test('키가 없으면 외부를 부르지 않고 ProviderUnavailable', async () => {
    const http = fakeHttp({});
    await expect(new KmaAdapter({ http, now }).getForecast(LOC)).rejects.toBeInstanceOf(
      ProviderUnavailable,
    );
    expect(http.calls).toEqual([]);
  });

  test.each([
    ['2026-12-10T12:44:00Z', '20261210', '2000'],
    ['2026-12-10T12:45:00Z', '20261210', '2100'],
    ['2026-12-10T15:10:00Z', '20261210', '2300'], // KST 00:10 → 전날 23시
  ])('발표 시각 %s', (iso, base_date, base_time) => {
    expect(forecastBaseTime(new Date(iso))).toEqual({ base_date, base_time });
  });
});

describe('OpenMeteoAdapter', () => {
  test('첫 시각 값을 AirQuality로 번역한다 (가스는 ppm)', async () => {
    const http = fakeHttp({ [f.OPEN_METEO_URL]: f.openMeteoOk });
    const aq = await new OpenMeteoAdapter({ http }).getCurrent(LOC);
    expect(aq).toEqual({
      observedAt: '2026-12-10T00:00',
      pm10: 31.4,
      pm25: 18.2,
      o3: 0.0112,
      no2: 0.0221,
      co: 0.25,
      so2: 0.0023,
      grade: 2,
      index: null,
      source: 'Open-Meteo (Units Converted)',
    });
  });

  test('null 측정값은 null로 둔다', async () => {
    const hourly = { ...f.openMeteoOk.hourly, ozone: [null], pm10: [null] };
    const http = fakeHttp({ [f.OPEN_METEO_URL]: { hourly } });
    const aq = await new OpenMeteoAdapter({ http }).getCurrent(LOC);
    expect(aq.o3).toBeNull();
    expect(aq.pm10).toBeNull();
  });

  test('자료가 없으면 null', async () => {
    const http = fakeHttp({ [f.OPEN_METEO_URL]: f.openMeteoNoHourly });
    await expect(new OpenMeteoAdapter({ http }).getCurrent(LOC)).resolves.toBeNull();
  });
});

describe('NmcAdapter', () => {
  const make = (routes) => {
    const http = fakeHttp(routes);
    return {
      http,
      adapter: new NmcAdapter({ endpoint: f.NMC_ENDPOINT, serviceKey: 'svc', http }),
    };
  };

  test('내부 조건을 NMC 파라미터로 번역한다', async () => {
    const { http, adapter } = make({ [f.NMC_URL]: f.nmcResponse([]) });
    await adapter.search({ sido: '서울특별시', department: 'D001', name: '건대' });
    expect(http.calls[0].params).toEqual({
      ServiceKey: 'svc',
      _type: 'json',
      Q0: '서울특별시',
      QD: 'D001',
      QN: '건대',
      pageNo: 1,
      numOfRows: 10,
    });
  });

  test('항목을 MedicalFacility로 번역한다 (진료 시간은 hours)', async () => {
    const { adapter } = make({ [f.NMC_URL]: f.nmcResponse([f.nmcItem(1)]) });
    const [facility] = await adapter.search({ sido: '서울특별시' });
    expect(facility).toEqual({
      id: 'A110001',
      name: '테스트병원1',
      address: '서울특별시 광진구 능동로 1',
      phone: '02-000-0001',
      typeCode: 'B',
      typeName: '병원',
      emergencyClassCode: 'G099',
      emergencyClassName: '응급의료기관 이외',
      emergencyRoom: 2,
      postCode1: 50,
      postCode2: 29,
      rowNumber: 1,
      lat: f.nmcItem(1).wgs84Lat,
      lon: f.nmcItem(1).wgs84Lon,
      hours: [
        { day: 1, opensAt: '0900', closesAt: 1800 },
        { day: 6, opensAt: '0900', closesAt: '1300' },
      ],
    });
  });

  test('공개 응답 형식으로 되돌리면 원래 항목과 같다', async () => {
    const item = {
      ...f.nmcItem(3),
      dutyTel3: '02-111-1111',
      dutyEtc: '비고',
      dutyInf: '소개',
      dutyMapimg: '건대입구역 2번 출구',
      dutyTime8s: '1000',
      dutyTime8c: '1400',
    };
    const { adapter } = make({ [f.NMC_URL]: f.nmcResponse([item]) });
    const [facility] = await adapter.search({ sido: '서울특별시' });
    expect(toMedicalFacilityResponse(facility)).toEqual(item);
  });

  test('HTTP 오류는 ProviderUnavailable', async () => {
    const { adapter } = make({ [f.NMC_URL]: new Error('ECONNRESET') });
    await expect(adapter.search({ sido: 'x' })).rejects.toMatchObject({
      name: 'ProviderUnavailable',
      provider: 'medical',
    });
  });

  describe('#144 실패 원인 로그 (로거가 객체 인자를 남기지 않아 메시지에 넣는다, #28)', () => {
    const KEY = 'abc/def+ghi==';
    const messages = (spy) => spy.mock.calls.map(([msg]) => msg);
    const adapterWith = (route) =>
      new NmcAdapter({
        endpoint: f.NMC_ENDPOINT,
        serviceKey: KEY,
        http: fakeHttp({ [f.NMC_URL]: route }),
      });
    let error;
    let warn;
    beforeEach(() => {
      error = jest.spyOn(logger, 'error').mockImplementation(() => {});
      warn = jest.spyOn(logger, 'warn').mockImplementation(() => {});
    });
    afterEach(() => jest.restoreAllMocks());

    test('HTTP 오류 응답은 상태와 공공데이터포털 오류 본문을 남기고, 키는 가린다', async () => {
      const err = new Error('Request failed with status code 403');
      err.response = {
        status: 403,
        data: `<OpenAPI_ServiceResponse><cmmMsgHeader><returnAuthMsg>SERVICE_KEY_IS_NOT_REGISTERED_ERROR</returnAuthMsg>\n<returnReasonCode>30</returnReasonCode><key>${encodeURIComponent(KEY)}</key><raw>${KEY}</raw></cmmMsgHeader></OpenAPI_ServiceResponse>`,
      };
      await expect(adapterWith(err).search({ sido: 'x' })).rejects.toMatchObject({
        name: 'ProviderUnavailable',
      });
      const [msg] = messages(error);
      expect(msg).toMatch(/^NMC API HTTP error 403: /);
      expect(msg).toContain('SERVICE_KEY_IS_NOT_REGISTERED_ERROR');
      expect(msg).toContain('<returnReasonCode>30</returnReasonCode>');
      expect(msg).not.toContain(KEY);
      expect(msg).not.toContain(encodeURIComponent(KEY));
      expect(msg).not.toContain('\n');
    });

    test('긴 오류 본문은 잘라서 남긴다', async () => {
      const err = new Error('Request failed with status code 500');
      err.response = { status: 500, data: 'x'.repeat(1000) };
      await expect(adapterWith(err).search({ sido: 'x' })).rejects.toThrow();
      const [msg] = messages(error);
      expect(msg.length).toBeLessThan(400);
      expect(msg).toMatch(/\.\.\.$/);
    });

    test('resultCode 오류는 코드와 메시지를 남긴다', async () => {
      const adapter = adapterWith(f.nmcResponse(undefined, '22'));
      await expect(adapter.search({ sido: 'x' })).rejects.toThrow();
      expect(messages(warn)).toEqual(['NMC API returned error 22: SERVICE ERROR']);
    });

    test('JSON이 아닌 본문(XML)은 실패로 보고 본문 앞부분을 남긴다', async () => {
      const xml =
        '<?xml version="1.0"?><response><header><resultCode>00</resultCode></header></response>';
      await expect(adapterWith(xml).search({ sido: 'x' })).rejects.toMatchObject({
        name: 'ProviderUnavailable',
      });
      expect(messages(warn)).toEqual([`NMC API returned unexpected body: ${xml}`]);
    });

    test('연결 오류 메시지에 키가 섞여 있어도 가린다', async () => {
      await expect(
        adapterWith(new Error(`connect ETIMEDOUT ?ServiceKey=${KEY}`)).search({ sido: 'x' }),
      ).rejects.toThrow();
      expect(messages(error)).toEqual(['Medical API error: connect ETIMEDOUT ?ServiceKey=<KEY>']);
    });
  });
});

describe('GET /medical/search 요청 번역', () => {
  test('문서화된 9개 파라미터만 내부 조건으로 옮긴다', () => {
    expect(
      toMedicalQuery({
        Q0: '서울특별시',
        Q1: '광진구',
        QZ: 'B',
        QD: 'D001',
        QT: '1',
        QN: '건대',
        ORD: 'NAME',
        pageNo: '2',
        numOfRows: '5',
        ServiceKey: 'attacker-key',
        foo: 'bar',
      }),
    ).toEqual({
      sido: '서울특별시',
      sigungu: '광진구',
      facilityType: 'B',
      department: 'D001',
      dayOfWeek: '1',
      name: '건대',
      order: 'NAME',
      pageNo: '2',
      numOfRows: '5',
    });
  });

  test('요청으로 ServiceKey를 덮어쓸 수 없다', async () => {
    const http = fakeHttp({ [f.NMC_URL]: f.nmcResponse([]) });
    const adapter = new NmcAdapter({ endpoint: f.NMC_ENDPOINT, serviceKey: 'svc', http });
    await adapter.search(toMedicalQuery({ Q0: '서울특별시', ServiceKey: 'attacker-key' }));
    expect(http.calls[0].params.ServiceKey).toBe('svc');
  });

  test('요청으로 응답 형식(_type)을 바꿀 수 없다 (#144: 어댑터는 JSON만 읽는다)', async () => {
    const http = fakeHttp({ [f.NMC_URL]: f.nmcResponse([]) });
    const adapter = new NmcAdapter({ endpoint: f.NMC_ENDPOINT, serviceKey: 'svc', http });
    await adapter.search(toMedicalQuery({ Q0: '서울특별시', _type: 'xml' }));
    expect(http.calls[0].params._type).toBe('json');
  });
});

describe('toKmaGrid (#143, 기상청 LCC 격자 변환)', () => {
  const { toKmaGrid } = require('../../../services/safety-info/adapters/kma/grid');

  test.each([
    ['픽스처 (기상청 격자 API 응답과 같음)', '127.0793', '37.5407', { nx: 62, ny: 126 }],
    ['서울시청', 126.978, 37.5665, { nx: 60, ny: 127 }],
    ['부산시청', 129.0756, 35.1796, { nx: 98, ny: 76 }],
    ['제주시', 126.5312, 33.4996, { nx: 53, ny: 38 }],
  ])('%s → 격자', (_, lon, lat, grid) => {
    expect(toKmaGrid(lon, lat)).toEqual(grid);
  });

  test.each([
    ['숫자가 아님', 'abc', '37.5'],
    ['빈 값', undefined, '37.5'],
    ['위도 범위 밖', '127', '90'],
  ])('%s → null', (_, lon, lat) => {
    expect(toKmaGrid(lon, lat)).toBeNull();
  });

  test('좌표가 잘못되면 외부를 부르지 않고 KMA_API_ERROR', async () => {
    const http = fakeHttp({});
    await expect(
      new KmaAdapter({ authKey: 'k', http }).getForecast({ lon: 'abc', lat: '37.5' }),
    ).rejects.toMatchObject({ code: 'KMA_API_ERROR', statusCode: 500 });
    expect(http.calls).toEqual([]);
  });
});
