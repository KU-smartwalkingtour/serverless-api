const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { Readable } = require('node:stream');
const { mockClient } = require('aws-sdk-client-mock');
const { S3Client, GetObjectCommand } = require('@aws-sdk/client-s3');
const { loadSstConfig } = require('../helpers/load-sst-config');

const LEGACY_BUCKET = 'ku-smartwalkingtour-seoultrail-gpxstorage-bucket';
const ACCOUNT_ID = '123456789012';
const PRODUCTION_BUCKET = `ku-swt-production-gpx-${ACCOUNT_ID}-ap-northeast-2-an`;
const TABLE_NAMES = {
  user: 'USER_TABLE',
  authData: 'AUTH_DATA_TABLE',
  courseData: 'COURSE_DATA_TABLE',
  userCourse: 'USER_COURSE_TABLE',
};
/** #53(D3): 기존 5개 Lambda는 지웠다. 도메인 Lambda 4개가 받는 운영 원본 테이블(환경 변수 이름 → outputs.tables 키). */
const DOMAIN_TABLES = {
  CourseCatalogFunction: {
    COURSE_DATA_TABLE_NAME: 'courseData',
    USER_COURSE_TABLE_NAME: 'userCourse', // #55 · D13: 최근 본 코스 기록
  },
  UserActivityFunction: {
    COURSE_DATA_TABLE_NAME: 'courseData',
    USER_COURSE_TABLE_NAME: 'userCourse',
    USER_TABLE_NAME: 'user',
  },
  IdentityFunction: {
    USER_TABLE_NAME: 'user',
    USER_COURSE_TABLE_NAME: 'userCourse',
    AUTH_DATA_TABLE_NAME: 'authData',
  },
  SafetyInfoFunction: {},
  // #58 · D11: 가입 확인 트리거는 프로필 테이블만 쓴다.
  IdentityPostConfirmationFunction: { USER_TABLE_NAME: 'user' },
};
const LEGACY_FUNCTIONS = [
  'AuthFunction',
  'CoursesFunction',
  'MedicalFunction',
  'UserFunction',
  'WeatherFunction',
];

function expectResourceBindings({ functions, outputs }, prefix, bucket) {
  expect(outputs).toEqual({
    api: 'https://api.example.com',
    gpxBucket: bucket,
    dataAccessLayerVersion: 'version:DataAccessLayer',
    tables: {
      user: `${prefix}USER_TABLE`,
      authData: `${prefix}AUTH_DATA_TABLE`,
      courseData: `${prefix}COURSE_DATA_TABLE`,
      userCourse: `${prefix}USER_COURSE_TABLE`,
    },
  });

  expect(Object.keys(functions).sort()).toEqual(Object.keys(DOMAIN_TABLES).sort());
  for (const name of LEGACY_FUNCTIONS) expect(functions).not.toHaveProperty(name);

  // 함수마다 필요한 이 stage의 테이블만 받는다. 권한·환경 변수 전체 대조는 function-iam.test.js에서 한다.
  for (const [name, tableEnv] of Object.entries(DOMAIN_TABLES)) {
    const fn = functions[name];
    const tableNames = Object.values(tableEnv).map((key) => outputs.tables[key]);
    for (const [envKey, key] of Object.entries(tableEnv))
      expect(fn.environment[envKey]).toBe(outputs.tables[key]);
    // SAFETY_CACHE 권한(#63)은 tests/infra/safety-cache.test.js에서 따로 확인한다
    const referenced = fn.permissions
      .filter(({ actions }) => actions.some((action) => action.startsWith('dynamodb:')))
      .flatMap(({ resources }) => resources)
      .filter((arn) => !arn.endsWith('-SAFETY_CACHE'))
      .map(
        (arn) =>
          arn.match(/^arn:aws:dynamodb:ap-northeast-2:\*:table\/([^/]+)(\/index\/[^/*]+)?$/)?.[1],
      );
    expect(new Set(referenced)).toEqual(new Set(tableNames));
  }

  expect(functions.CourseCatalogFunction.environment.GPX_BUCKET_NAME).toBe(bucket);
  const bucketArn = `arn:aws:s3:::${bucket}`;
  expect(functions.CourseCatalogFunction.permissions).toContainEqual({
    actions: ['s3:GetObject'],
    resources: [`${bucketArn}/*`],
  });
}

test('dev 테이블의 키와 GSI가 Terraform prod-data 스키마와 일치한다', async () => {
  const { tables, buckets } = await loadSstConfig();
  const primaryIndex = { hashKey: 'user_id', rangeKey: 'sort_key' };
  expect(Object.keys(tables).sort()).toEqual([
    'AuthDataTable', 'CourseDataTable', 'SafetyCacheTable', 'UserCourseTable', 'UserTable',
  ]);
  expect(tables.UserTable.args).toEqual({
    fields: { user_id: 'string', sort_key: 'string', email: 'string' },
    primaryIndex,
    globalIndexes: {
      EmailIndex: { hashKey: 'email', projection: 'all' },
    },
    transform: { table: { name: 'ku-swt-dev-USER_TABLE' } },
  });
  expect(tables.AuthDataTable.args).toEqual({
    fields: { user_id: 'string', sort_key: 'string', email: 'string', token_hash: 'string' },
    primaryIndex,
    globalIndexes: {
      TokenHashIndex: { hashKey: 'token_hash', projection: 'all' },
      auth_email_index: { hashKey: 'email', projection: 'all' },
    },
    transform: { table: { name: 'ku-swt-dev-AUTH_DATA_TABLE' } },
  });
  expect(tables.CourseDataTable.args).toEqual({
    fields: { course_id: 'string' },
    primaryIndex: { hashKey: 'course_id' },
    transform: { table: { name: 'ku-swt-dev-COURSE_DATA_TABLE' } },
  });
  expect(tables.UserCourseTable.args).toEqual({
    fields: { user_id: 'string', sort_key: 'string', saved_at: 'string', updated_at: 'string' },
    primaryIndex,
    globalIndexes: {
      usercourse_saved_at_index: { hashKey: 'user_id', rangeKey: 'saved_at', projection: 'all' },
      usercourse_updated_at_index: { hashKey: 'user_id', rangeKey: 'updated_at', projection: 'all' },
    },
    transform: { table: { name: 'ku-swt-dev-USER_COURSE_TABLE' } },
  });
  expect(Object.keys(buckets)).toEqual(['GpxBucket']);
});

test.each(['dev', 'personal-stage'])('%s stage의 환경 변수와 IAM은 자체 리소스만 참조한다', async (stage) => {
  const result = await loadSstConfig({
    stage,
    env: { AWS_ACCOUNT_ID: ACCOUNT_ID, GPX_BUCKET_NAME: PRODUCTION_BUCKET },
  });
  expectResourceBindings(result, `ku-swt-${stage}-`, `ku-swt-${stage}-gpxbucket`);
  for (const fn of Object.values(result.functions)) {
    const resources = fn.permissions.flatMap(({ resources }) => resources);
    for (const table of Object.values(TABLE_NAMES)) {
      expect(Object.values(fn.environment)).not.toContain(table);
      expect(resources.join('\n')).not.toContain(`table/${table}`);
    }
    const bindings = JSON.stringify([fn.environment, resources]);
    expect(bindings).not.toContain('ku-swt-production-gpx');
    expect(bindings).not.toContain(LEGACY_BUCKET);
  }
});

test.each([
  [{ AWS_ACCOUNT_ID: ACCOUNT_ID }, PRODUCTION_BUCKET],
  [{}, 'ku-swt-production-gpx'],
  [{ AWS_ACCOUNT_ID: ACCOUNT_ID, GPX_BUCKET_NAME: 'custom-prod-gpx-bucket' }, 'custom-prod-gpx-bucket'],
])('production은 Terraform 리소스를 참조한다 (%j)', async (env, bucket) => {
  const result = await loadSstConfig({ stage: 'production', env });
  // SST가 만드는 테이블은 캐시(SAFETY_CACHE, #107)뿐이고 운영 원본 테이블은 만들지 않는다
  expect(Object.keys(result.tables)).toEqual(['SafetyCacheTable']);
  expect(result.buckets).toEqual({});
  expectResourceBindings(result, '', bucket);
});

describe('런타임 리소스 이름', () => {
  let s3Mock;

  beforeEach(() => {
    jest.replaceProperty(process, 'env', {});
    s3Mock = mockClient(S3Client);
  });

  afterEach(() => {
    s3Mock.restore();
    jest.restoreAllMocks();
  });

  test.each([
    ['USER', 'USER_TABLE_NAME', 'local-USER_TABLE'],
    ['AUTH_DATA', 'AUTH_DATA_TABLE_NAME', 'local-AUTH_DATA_TABLE'],
    ['COURSE_DATA', 'COURSE_DATA_TABLE_NAME', 'local-COURSE_DATA_TABLE'],
    ['USER_COURSE', 'USER_COURSE_TABLE_NAME', 'local-USER_COURSE_TABLE'],
  ])('TABLES.%s는 환경 변수를 조회하고 Lambda에서 누락되면 실패한다', (key, envKey, fallback) => {
    const config = require('../../src/config/dynamodb');
    const tableName = () => config.TABLES[key];
    expect(tableName()).toBe(fallback);
    process.env.AWS_LAMBDA_FUNCTION_NAME = 'test-function';
    process.env[envKey] = '  ku-swt-dev-example  ';
    expect(tableName()).toBe('ku-swt-dev-example');
    process.env[envKey] = '   ';
    expect(tableName).toThrow(`${envKey} environment variable must be configured`);
    delete process.env[envKey];
    expect(tableName).toThrow(`${envKey} environment variable must be configured`);
  });

  test('TABLE_NAME은 열거 가능한 COURSE_DATA getter다', () => {
    const config = require('../../src/config/dynamodb');
    expect(Object.keys(config)).toContain('TABLE_NAME');
    expect(config.TABLE_NAME).toBe('local-COURSE_DATA_TABLE');
    process.env.AWS_LAMBDA_FUNCTION_NAME = 'test-function';
    process.env.COURSE_DATA_TABLE_NAME = '  ku-swt-dev-COURSE_DATA_TABLE  ';
    const { TABLE_NAME } = config;
    expect(TABLE_NAME).toBe('ku-swt-dev-COURSE_DATA_TABLE');
    delete process.env.COURSE_DATA_TABLE_NAME;
    expect(() => config.TABLE_NAME).toThrow('COURSE_DATA_TABLE_NAME environment variable must be configured');
  });

  // #48: 기존 course-gpx.js의 S3 직접 접근을 지우고, 실제 핸들러가 조립한 S3GpxStore로 검사한다.
  // #52(D1): 좌표 Route는 CourseCatalog 도메인 Lambda가 처리한다.
  const coordinatesEvent = {
    routeKey: 'GET /courses/{courseId}/coordinates',
    pathParameters: { courseId: 'test-course' },
  };
  // 트랙 구간은 점이 두 개 이상이어야 좌표로 읽힌다.
  const tinyGpx =
    '<gpx xmlns="http://www.topografix.com/GPX/1/1"><trk><trkseg><trkpt lat="37.5" lon="127.0"/><trkpt lat="37.6" lon="127.1"/></trkseg></trk></gpx>';
  const coursesHandler = () => require('../../services/course-catalog/handler').handler;

  test.each([
    [{ GPX_BUCKET_NAME: '  ku-swt-dev-gpxbucket  ', AWS_LAMBDA_FUNCTION_NAME: 'test-function' }, 'ku-swt-dev-gpxbucket'],
    [{ GPX_BUCKET_NAME: 'ku-swt-dev-gpxbucket' }, 'ku-swt-dev-gpxbucket'],
    [{}, 'local-gpx-bucket'],
  ])('CourseCatalog 좌표 조회는 GetObject에 설정된 버킷이나 로컬 기본값을 사용한다 (%j)', async (env, bucket) => {
    Object.assign(process.env, env);
    s3Mock.on(GetObjectCommand).resolves({ Body: Readable.from([Buffer.from(tinyGpx)]) });
    const res = await coursesHandler()(coordinatesEvent);
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toEqual([
      { lat: 37.5, lon: 127 },
      { lat: 37.6, lon: 127.1 },
    ]);
    expect(s3Mock.commandCalls(GetObjectCommand).map((call) => call.args[0].input)).toEqual([
      { Bucket: bucket, Key: 'gpx_files/test-course.gpx' },
    ]);
  });

  test.each([
    ['누락', {}],
    ['공백뿐', { GPX_BUCKET_NAME: '   ' }],
  ])('Lambda에서 GPX_BUCKET_NAME이 %s이면 S3 호출 전에 500으로 실패한다', async (_label, env) => {
    Object.assign(process.env, { AWS_LAMBDA_FUNCTION_NAME: 'test-function' }, env);
    const { logger } = require('../../src/utils/logger');
    const logError = jest.spyOn(logger, 'error').mockImplementation(() => {});
    const res = await coursesHandler()(coordinatesEvent);
    expect(res.statusCode).toBe(500);
    expect(JSON.parse(res.body).error.code).toBe('UNEXPECTED_ERROR');
    expect(logError).toHaveBeenCalledWith(
      'CourseCatalog handler error',
      expect.objectContaining({ error: 'GPX_BUCKET_NAME environment variable must be configured' }),
    );
    expect(s3Mock.calls()).toHaveLength(0);
  });
});

describe('dev 시드 스크립트 안전장치', () => {
  const source = fs.readFileSync(path.join(__dirname, '../../scripts/seed-dev-fixtures.js'), 'utf8');
  const courseTable = 'ku-swt-dev-COURSE_DATA_TABLE';
  const gpxBucket = 'ku-swt-dev-gpxbucket';

  function runSeed(args, env = {}) {
    const process = { argv: ['node', 'seed-dev-fixtures.js', ...args], env };
    const console = { log: jest.fn(), error: jest.fn() };
    const loadModule = jest.fn((name) => {
      if (name === 'node:util') return require(name);
      throw new Error(`Unexpected module: ${name}`);
    });
    vm.runInNewContext(source, { process, console, require: loadModule });
    expect(loadModule.mock.calls).toEqual([['node:util']]);
    return { process, console };
  }

  test.each([
    ...Object.values(TABLE_NAMES),
    'ku-swt-production-COURSE_DATA_TABLE',
    'ku-swt-dev-COURSE_DATA_Production',
    'ku-swt-dev-COURSE DATA TABLE',
  ])(
    '--execute로 허용되지 않는 테이블 %s를 지정하면 종료 코드 2를 반환한다',
    (name) => {
      const result = runSeed(['--execute', '--course-table', name, '--gpx-bucket', gpxBucket]);
      expect(result.process.exitCode).toBe(2);
      expect(result.console.error).toHaveBeenCalledWith(expect.stringContaining('ku-swt-dev-'));
    },
  );

  test.each([
    PRODUCTION_BUCKET,
    LEGACY_BUCKET,
    'ku-swt-dev-Production-gpx',
    `ku-swt-dev-${LEGACY_BUCKET.toUpperCase()}`,
  ])(
    '--execute로 운영 또는 구 버킷 %s를 지정하면 종료 코드 2를 반환한다',
    (name) => {
      const result = runSeed(['--execute'], {
        COURSE_DATA_TABLE_NAME: courseTable,
        GPX_BUCKET_NAME: name,
      });
      expect(result.process.exitCode).toBe(2);
      expect(result.console.error).toHaveBeenCalledWith(expect.stringContaining('non-production'));
    },
  );

  test.each(['production', 'prod', 'PRODUCTION', 'personal-Production-copy'])(
    '--stage %s를 지정하면 dev 리소스도 거부한다',
    (stage) => {
      const result = runSeed(['--execute', '--stage', stage], {
        COURSE_DATA_TABLE_NAME: courseTable,
        GPX_BUCKET_NAME: gpxBucket,
      });
      expect(result.process.exitCode).toBe(2);
      expect(result.console.error).toHaveBeenCalledWith('Production stages cannot be seeded');
    },
  );

  test.each(['', '-personal', 'personal.stage', 'personal stage'])(
    'stage 이름 %j의 형식이 잘못되면 종료 코드 2를 반환한다',
    (stage) => {
      const result = runSeed([`--stage=${stage}`], {
        COURSE_DATA_TABLE_NAME: courseTable,
        GPX_BUCKET_NAME: gpxBucket,
      });
      expect(result.process.exitCode).toBe(2);
      expect(result.console.error).toHaveBeenCalledWith(expect.stringContaining('Set --stage'));
    },
  );

  test.each(['seungwoo', 'Personal_Stage-2'])('개인 stage %s에서 dry-run이 성공한다', (stage) => {
    const table = `ku-swt-${stage}-COURSE_DATA_TABLE`;
    const bucket = `ku-swt-${stage.toLowerCase()}-gpxbucket`;
    const result = runSeed(['--stage', stage, '--course-table', table, '--gpx-bucket', bucket, '--dry-run']);
    expect(result.process.exitCode).toBeUndefined();
    expect(result.console.log.mock.calls).toEqual([1, 2].map((number) => {
      const id = `seoultrail_dev_fixture_${number}`;
      return [`[dry-run] ${table}/${id} and s3://${bucket}/gpx_files/${id}.gpx`];
    }));
  });

  test.each([
    [courseTable, 'ku-swt-seungwoo-gpxbucket', '--course-table'],
    ['ku-swt-seungwoo-COURSE_DATA_TABLE', gpxBucket, '--gpx-bucket'],
  ])('개인 stage에서 dev 리소스를 거부한다 (%s, %s)', (table, bucket, option) => {
    const result = runSeed([
      '--execute', '--stage', 'seungwoo', '--course-table', table, '--gpx-bucket', bucket,
    ]);
    expect(result.process.exitCode).toBe(2);
    expect(result.console.error).toHaveBeenCalledWith(expect.stringContaining(option));
  });

  test.each([[[]], [['--dry-run']]])('dry-run에서 두 코스와 GPX 경로를 출력한다 (%j)', (args) => {
    const result = runSeed(args, {
      COURSE_DATA_TABLE_NAME: courseTable,
      GPX_BUCKET_NAME: gpxBucket,
    });
    expect(result.process.exitCode).toBeUndefined();
    expect(result.console.log.mock.calls).toEqual([1, 2].map((number) => {
      const id = `seoultrail_dev_fixture_${number}`;
      return [`[dry-run] ${courseTable}/${id} and s3://${gpxBucket}/gpx_files/${id}.gpx`];
    }));
  });
});
