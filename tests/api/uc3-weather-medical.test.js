/**
 * #40 응답 스냅샷: UC3 날씨·의료 (Weather Lambda 3개, Medical Lambda 1개 Route).
 * 외부 API(기상청, Open-Meteo, 국립중앙의료원)는 axios를 jest.mock으로 바꿔 고정 응답을 준다.
 * describe 이름은 sst.config.ts의 routeKey와 같아야 한다(route-coverage.test.js가 확인).
 */
const { invoke, useFixedClock } = require('../helpers/api-harness');
const { handler: getIntegratedWeatherHandler } = require('../../services/safety-info/handler');

const { mockClient } = require('aws-sdk-client-mock');
const { DynamoDBDocumentClient } = require('@aws-sdk/lib-dynamodb');

const weather = require('../../src/functions/weather');
const medical = require('../../src/functions/medical');
const { fakeExternalApis } = require('../fixtures/api');

jest.mock('axios', () => ({ get: jest.fn() }));
const axios = require('axios');

// 이 Route들은 DynamoDB를 쓰지 않는다. 호출이 생기면 실패하게 둔다.
const ddbMock = mockClient(DynamoDBDocumentClient);

useFixedClock();

const HERE = { lat: '37.5407', lon: '127.0793' };
const networkError = () =>
  Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });

beforeEach(() => {
  ddbMock.reset();
  ddbMock.onAnyCommand().rejects(new Error('테스트에 등록하지 않은 DynamoDB 호출'));
  axios.get.mockReset().mockImplementation(fakeExternalApis());
});

afterEach(() => {
  expect(ddbMock.calls()).toHaveLength(0);
});

describe('GET /weather', () => {
  const route = 'GET /weather';

  test('200 정상: 날씨와 대기질', async () => {
    expect(await invoke(getIntegratedWeatherHandler, route, { query: HERE })).toMatchSnapshot();
  });

  test('200 정상: 대기질만 실패하면 airQuality가 null', async () => {
    axios.get.mockImplementation(fakeExternalApis({ airQuality: networkError() }));
    expect(await invoke(getIntegratedWeatherHandler, route, { query: HERE })).toMatchSnapshot();
  });

  test('400 필수 쿼리(lat) 누락', async () => {
    expect(
      await invoke(getIntegratedWeatherHandler, route, { query: { lon: HERE.lon } }),
    ).toMatchSnapshot();
  });
});

describe('GET /weather/summary', () => {
  const route = 'GET /weather/summary';

  test('200 정상', async () => {
    expect(await invoke(weather.handler, route, { query: HERE })).toMatchSnapshot();
  });

  test('400 쿼리 없음', async () => {
    expect(await invoke(weather.handler, route, {})).toMatchSnapshot();
  });
});

describe('GET /weather/airquality', () => {
  const route = 'GET /weather/airquality';

  test('200 정상', async () => {
    expect(await invoke(weather.handler, route, { query: HERE })).toMatchSnapshot();
  });

  test('400 쿼리 없음', async () => {
    expect(await invoke(weather.handler, route, {})).toMatchSnapshot();
  });

  test('404 대기질 데이터 없음', async () => {
    axios.get.mockImplementation(fakeExternalApis({ airQuality: { latitude: 37.54 } }));
    expect(await invoke(weather.handler, route, { query: HERE })).toMatchSnapshot();
  });
});

describe('Weather 핸들러 공통', () => {
  test('404 핸들러에 없는 routeKey', async () => {
    expect(await invoke(weather.handler, 'GET /weather/unknown', {})).toMatchSnapshot();
  });
});

describe('GET /medical/search', () => {
  const route = 'GET /medical/search';

  test('200 정상', async () => {
    expect(
      await invoke(medical.handler, route, { query: { Q0: '서울특별시', Q1: '광진구' } }),
    ).toMatchSnapshot();
  });

  test('200 정상: 검색 결과 없음', async () => {
    axios.get.mockImplementation(
      fakeExternalApis({
        medical: { response: { header: { resultCode: '00' }, body: { items: '' } } },
      }),
    );
    expect(
      await invoke(medical.handler, route, { query: { Q0: '서울특별시', Q1: '광진구' } }),
    ).toMatchSnapshot();
  });

  test('400 검색 조건 없음', async () => {
    expect(await invoke(medical.handler, route, {})).toMatchSnapshot();
  });

  test('503 외부 API 실패 및 대체 캐시 없음', async () => {
    axios.get.mockImplementation(fakeExternalApis({ medical: networkError() }));
    expect(await invoke(medical.handler, route, { query: { Q0: '서울특별시' } })).toMatchSnapshot();
  });
});

describe('Medical 핸들러 공통', () => {
  test('404 핸들러에 없는 routeKey', async () => {
    expect(await invoke(medical.handler, 'GET /medical/unknown', {})).toMatchSnapshot();
  });
});
