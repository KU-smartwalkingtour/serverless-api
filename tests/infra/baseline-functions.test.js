/**
 * #116 · P1 2절, PORT_CONTRACTS 2절, #52(D1). 배포 없이 Route와 도메인 Lambda의 권한 경계를 확인한다.
 */
const fs = require('node:fs');
const path = require('node:path');
const esbuild = require('esbuild');
const { loadSstConfig } = require('../helpers/load-sst-config');

const layerDir = path.resolve(__dirname, '../../layers/data-access/nodejs');

/** #52(D1): 업무 Route 27개 → 도메인 Lambda 4개. 상태·문서 3개는 인라인 Lambda로 남는다. */
const DOMAIN_ROUTES = {
  CourseCatalogFunction: [
    'GET /courses/home',
    'GET /courses/course',
    'GET /courses/{courseId}',
    'GET /courses/{courseId}/coordinates',
  ],
  UserActivityFunction: [
    'PUT /user/coordinates',
    'GET /user/stats',
    'POST /user/stats/walk',
    'GET /user/courses/saved-courses',
    'PUT /user/courses/saved-courses/{courseId}',
    'DELETE /user/courses/saved-courses/{courseId}',
    'GET /user/courses/recent-courses',
    'PUT /user/courses/recent-courses/{courseId}',
    'DELETE /user/courses/recent-courses/{courseId}',
  ],
  IdentityFunction: [
    'POST /auth/register',
    'POST /auth/login',
    'POST /auth/refresh-token',
    'POST /auth/forgot-password/send',
    'POST /auth/forgot-password/verify',
    'POST /auth/logout',
    'GET /user/profile',
    'PATCH /user/settings',
    'PATCH /user/password',
    'DELETE /user/withdraw',
  ],
  SafetyInfoFunction: [
    'GET /weather',
    'GET /weather/summary',
    'GET /weather/airquality',
    'GET /medical/search',
  ],
};
const SERVICE = {
  CourseCatalogFunction: 'course-catalog',
  UserActivityFunction: 'user-activity',
  IdentityFunction: 'identity',
  SafetyInfoFunction: 'safety-info',
};
/** JWT 인가자가 없는 업무 Route(기존과 같다). */
const PUBLIC_ROUTES = [
  'POST /auth/register',
  'POST /auth/login',
  'POST /auth/refresh-token',
  'POST /auth/forgot-password/send',
  'POST /auth/forgot-password/verify',
];
const INLINE = {
  'GET /health': 'src/functions/health/index.handler',
  'GET /api-docs': 'src/functions/docs/index.handler',
  'GET /api-docs/json': 'src/functions/docs/json.handler',
};
/** #53(D3): Route가 모두 떠난 기존 5개 Lambda는 정의까지 지웠다. */
const LEGACY_FUNCTIONS = [
  'AuthFunction',
  'CoursesFunction',
  'UserFunction',
  'WeatherFunction',
  'MedicalFunction',
];

describe.each(['dev', 'production'])('%s 도메인 Lambda', (stage) => {
  let config;
  beforeAll(async () => {
    config = await loadSstConfig({
      stage,
      env: { KMA_API_KEY: 'fixture', NMC_HOSPITAL_KEY: 'nmc-fixture' },
    });
  });

  test('업무 Route 27개는 도메인 Lambda 4개로 가고 JWT 인가 여부는 기존과 같다', () => {
    const business = config.routes.filter(({ routeKey }) => !INLINE[routeKey]);
    expect(business).toHaveLength(27);
    const expected = Object.entries(DOMAIN_ROUTES).flatMap(([functionName, keys]) =>
      keys.map((routeKey) => {
        const isPublic = PUBLIC_ROUTES.includes(routeKey);
        return {
          routeKey,
          functionName,
          handler: 'services/' + SERVICE[functionName] + '/handler.handler',
          authorizer: isPublic ? undefined : 'authorizer-id',
          auth: !isPublic,
        };
      }),
    );
    const byKey = (a, b) => a.routeKey.localeCompare(b.routeKey);
    expect([...business].sort(byKey)).toEqual(expected.sort(byKey));
    for (const functionName of Object.keys(DOMAIN_ROUTES)) {
      expect(config.functions[functionName]).toMatchObject({
        memory: '256 MB',
        timeout: functionName === 'SafetyInfoFunction' ? '15 seconds' : '10 seconds',
      });
    }
  });

  test('기존 5개 Lambda는 정의도 Route도 없다 (#53)', () => {
    const targets = new Set(config.routes.map(({ functionName }) => functionName));
    for (const name of LEGACY_FUNCTIONS) {
      expect(config.functions).not.toHaveProperty(name);
      expect(targets.has(name)).toBe(false);
    }
    for (const { handler } of config.routes)
      expect(handler).not.toMatch(/^src\/functions\/(auth|courses|user|weather|medical)\//);
  });

  test('상태·문서 3개 Route는 인증 없는 인라인 Lambda로 남는다', () => {
    const inline = config.routes.filter(({ routeKey }) => INLINE[routeKey]);
    expect(
      inline.map(({ routeKey, functionName, handler, auth }) => ({
        routeKey,
        functionName,
        handler,
        auth,
      })),
    ).toEqual(
      Object.entries(INLINE).map(([routeKey, handler]) => ({
        routeKey,
        functionName: null,
        handler,
        auth: false,
      })),
    );
  });

  test('각 함수는 조립하는 포트가 실제로 쓰는 테이블·작업과 환경 변수만 선언한다', () => {
    const { functions, outputs, tables, buckets } = config;
    const { courseData, user, userCourse, authData } = outputs.tables;
    const cache = tables.SafetyCacheTable;
    const table = (name) => 'arn:aws:dynamodb:ap-northeast-2:*:table/' + name;
    const grant = (resources, ...actions) => ({
      actions: actions.map((a) => (a.includes(':') ? a : 'dynamodb:' + a)),
      resources: [].concat(resources),
    });
    const check = (fn, environment, permissions) => {
      expect(fn.environment).toStrictEqual(environment);
      expect(fn.permissions).toEqual(permissions);
    };
    const gpx =
      stage === 'production'
        ? { name: 'ku-swt-production-gpx', arn: 'arn:aws:s3:::ku-swt-production-gpx' }
        : buckets.GpxBucket;

    check(
      functions.CourseCatalogFunction,
      {
        COURSE_DATA_TABLE_NAME: courseData,
        USER_COURSE_TABLE_NAME: userCourse,
        GPX_BUCKET_NAME: gpx.name,
      },
      [
        grant(table(courseData), 'GetItem', 'Scan'),
        grant(gpx.arn + '/*', 's3:GetObject'),
        // #55 · D13: 최근 본 코스 기록은 조건부 UpdateItem만
        grant(table(userCourse), 'UpdateItem'),
      ],
    );
    check(
      functions.UserActivityFunction,
      {
        COURSE_DATA_TABLE_NAME: courseData,
        USER_COURSE_TABLE_NAME: userCourse,
        USER_TABLE_NAME: user,
      },
      [
        grant(table(courseData), 'GetItem', 'BatchGetItem'),
        grant(table(userCourse), 'GetItem', 'PutItem', 'UpdateItem', 'DeleteItem'),
        grant(
          [
            table(userCourse) + '/index/usercourse_saved_at_index',
            table(userCourse) + '/index/usercourse_updated_at_index',
          ],
          'Query',
        ),
        grant(table(user), 'GetItem', 'UpdateItem'),
      ],
    );
    check(
      functions.IdentityFunction,
      {
        USER_TABLE_NAME: user,
        USER_COURSE_TABLE_NAME: userCourse,
        AUTH_DATA_TABLE_NAME: authData,
        COGNITO_USER_POOL_ID: 'user-pool-id',
        COGNITO_CLIENT_ID: 'user-pool-client-id',
      },
      [
        grant(table(user), 'GetItem', 'PutItem', 'UpdateItem'),
        grant(table(user) + '/index/EmailIndex', 'Query'),
        grant(table(userCourse), 'Query', 'BatchWriteItem'),
        grant(table(authData), 'Query', 'UpdateItem'),
        grant(
          'arn:aws:cognito-idp:ap-northeast-2:000000000000:userpool/user-pool-id',
          'cognito-idp:AdminConfirmSignUp',
          'cognito-idp:AdminUpdateUserAttributes',
          'cognito-idp:AdminDisableUser',
          'cognito-idp:AdminUserGlobalSignOut',
        ),
      ],
    );
    check(
      functions.SafetyInfoFunction,
      {
        KMA_API_KEY: 'fixture',
        NMC_HOSPITAL_ENDPOINT: 'https://apis.data.go.kr/B552657/HsptlAsembySearchService',
        NMC_HOSPITAL_KEY: 'nmc-fixture',
        SAFETY_CACHE_TABLE_NAME: cache.name,
      },
      [grant(table(cache.name), 'GetItem', 'PutItem')],
    );
    // #58 · D11: 가입 확인 트리거는 프로필 조건부 생성(PutItem)과 조건 충돌 때 저장된 행 읽기(GetItem)만 한다.
    check(functions.IdentityPostConfirmationFunction, { USER_TABLE_NAME: user }, [
      grant(table(user), 'GetItem', 'PutItem'),
    ]);
  });

  test('가입 확인 트리거(#58): Route 없이 User Pool의 Post-Confirmation에만 연결된다', () => {
    const fn = config.functions.IdentityPostConfirmationFunction;
    expect(fn).toMatchObject({
      handler: 'services/identity-post-confirmation/handler.handler',
      memory: '256 MB',
      timeout: '5 seconds',
    });
    expect(config.userPools.UserPool.triggers).toEqual({
      postConfirmation: 'fn:IdentityPostConfirmationFunction',
    });
    expect(config.routes.map(({ functionName }) => functionName)).not.toContain(
      'IdentityPostConfirmationFunction',
    );
  });

  test('도메인 Lambda 권한에는 와일드카드 작업·리소스가 없다', () => {
    for (const name of [...Object.keys(DOMAIN_ROUTES), 'IdentityPostConfirmationFunction']) {
      for (const { actions, resources } of config.functions[name].permissions) {
        for (const action of actions) expect(action).not.toContain('*');
        for (const resource of resources) {
          expect(resource).not.toBe('*');
          expect(resource).not.toMatch(/\/index\/\*$/);
        }
      }
    }
  });

  test('단일 Layer의 패키지 경로와 도메인 함수 4개의 Layer·external 연결 (#43, #53)', () => {
    expect(config.layers).toEqual({
      DataAccessLayer: {
        layerName: 'ku-swt-' + stage + '-data-access',
        compatibleRuntimes: ['nodejs20.x'],
        code: {
          assets: { 'nodejs/node_modules/data-access': { path: layerDir } },
        },
      },
    });
    expect(config.layerOptions.DataAccessLayer).toEqual({ retainOnDelete: true });
    expect(Object.keys(config.functions).sort()).toEqual(
      [...Object.keys(DOMAIN_ROUTES), 'IdentityPostConfirmationFunction'].sort(),
    );
    // 저장소 고정표 기준: SafetyInfo와 #58 트리거는 keep, 나머지 3개는 published다(값은 발행본 ARN으로 같다).
    for (const fn of Object.values(config.functions)) {
      expect(fn.layers).toEqual(['layer:DataAccessLayer']);
      expect(fn.nodejs).toEqual({ format: 'cjs', esbuild: { external: ['data-access'] } });
    }
  });
});

test('Layer 아카이브는 실제 data-access 디렉터리의 절대 경로를 사용한다', async () => {
  const { layers } = await loadSstConfig();
  const archive = layers.DataAccessLayer.code.assets['nodejs/node_modules/data-access'];
  expect(path.isAbsolute(archive.path)).toBe(true);
  expect(archive.path).toBe(layerDir);
  expect(fs.statSync(archive.path).isDirectory()).toBe(true);
});

test('esbuild는 data-access 하위 모듈도 함수 번들에서 제외한다', async () => {
  const { functions } = await loadSstConfig();
  let bundlesWithLayerImport = 0;
  for (const { handler, nodejs } of Object.values(functions)) {
    const { metafile } = esbuild.buildSync({
      ...nodejs.esbuild,
      entryPoints: [handler.replace(/\.handler$/, '.js')],
      platform: 'node',
      target: 'node20',
      format: nodejs.format,
      bundle: true,
      metafile: true,
      write: false,
    });
    expect(Object.keys(metafile.inputs).filter((path) => path.includes('data-access/'))).toEqual(
      [],
    );
    const layerImports = Object.values(metafile.outputs)[0].imports.filter(({ path }) =>
      /^data-access(\/|$)/.test(path),
    );
    for (const imported of layerImports) expect(imported.external).toBe(true);
    if (layerImports.length > 0) bundlesWithLayerImport += 1;
  }
  // 이미 Layer를 import하는 함수(도메인 Lambda 네 개 이상)로 external 설정이 실제로 동작하는지 확인한다.
  expect(bundlesWithLayerImport).toBeGreaterThanOrEqual(4);
});

test('GPX 파서 등 다른 의존성은 external로 빼지 않고 함수 번들에 남긴다', async () => {
  const { functions } = await loadSstConfig();
  for (const { nodejs } of Object.values(functions)) {
    expect(nodejs.esbuild.external).toEqual(['data-access']);
  }
});
