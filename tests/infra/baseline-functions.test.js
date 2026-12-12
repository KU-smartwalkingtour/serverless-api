/** #116 · P1 2절, PORT_CONTRACTS 2절. 배포 없이 Route와 포트의 권한 경계를 확인한다. */
const fs = require('node:fs');
const path = require('node:path');
const esbuild = require('esbuild');
const { loadSstConfig } = require('../helpers/load-sst-config');

const layerDir = path.resolve(__dirname, '../../layers/data-access/nodejs');

const targets = {
  'GET /courses/home': ['CourseCatalogFunction', 'course-catalog'],
  'GET /user/stats': ['UserActivityFunction', 'user-activity'],
  'GET /user/profile': ['IdentityFunction', 'identity'],
  'GET /weather': ['SafetyInfoFunction', 'safety-info'],
};

describe.each(['dev', 'production'])('%s 도메인 Lambda', (stage) => {
  let config;
  beforeAll(async () => {
    config = await loadSstConfig({ stage, env: { KMA_API_KEY: 'fixture' } });
  });

  test('대표 경로 네 개는 기존 JWT 인가자를 사용한다', () => {
    for (const [routeKey, [functionName, service]] of Object.entries(targets)) {
      expect(config.routes.find((route) => route.routeKey === routeKey)).toMatchObject({
        functionName,
        handler: 'services/' + service + '/handler.handler',
        authorizer: 'authorizer-id',
      });
      expect(config.functions[functionName]).toMatchObject({
        memory: '256 MB',
        timeout: service === 'safety-info' ? '15 seconds' : '10 seconds',
      });
    }
  });

  test('나머지 26개 경로는 기존 함수와 직접 연결된 핸들러를 유지한다', () => {
    const others = config.routes.filter(({ routeKey }) => !targets[routeKey]);
    expect(others).toHaveLength(26);
    const legacy = {
      auth: 'AuthFunction',
      courses: 'CoursesFunction',
      user: 'UserFunction',
      weather: 'WeatherFunction',
      medical: 'MedicalFunction',
      health: 'src/functions/health/index.handler',
      'api-docs': 'src/functions/docs/index.handler',
      'api-docs/json': 'src/functions/docs/json.handler',
    };
    for (const { routeKey, functionName, handler } of others) {
      const path = routeKey.split(' /')[1];
      expect(functionName || handler).toBe(legacy[path] || legacy[path.split('/')[0]]);
    }
  });

  test('각 포트에 필요한 테이블·작업과 환경 변수만 선언한다', () => {
    const { functions, outputs, tables } = config;
    const { courseData, user, userCourse } = outputs.tables;
    const cache = tables.SafetyCacheTable;
    const grant = (name, ...actions) => ({
      resources: ['arn:aws:dynamodb:ap-northeast-2:*:table/' + name],
      actions: actions.map((a) => 'dynamodb:' + a),
    });
    const check = (fn, environment, permissions) => {
      expect(fn.environment).toStrictEqual(environment);
      expect(fn.permissions).toEqual(permissions);
    };
    check(functions.CourseCatalogFunction, { COURSE_DATA_TABLE_NAME: courseData }, [
      grant(courseData, 'Scan'),
    ]);
    check(functions.UserActivityFunction, { USER_TABLE_NAME: user }, [grant(user, 'GetItem')]);
    check(
      functions.IdentityFunction,
      { USER_TABLE_NAME: user, USER_COURSE_TABLE_NAME: userCourse },
      [grant(user, 'GetItem'), grant(userCourse, 'Query')],
    );
    check(
      functions.SafetyInfoFunction,
      { KMA_API_KEY: 'fixture', SAFETY_CACHE_TABLE_NAME: cache.name },
      [grant(cache.name, 'GetItem', 'PutItem')],
    );
  });

  test('단일 Layer의 패키지 경로와 여섯 함수의 Layer·external 연결', () => {
    expect(config.layers).toEqual({
      DataAccessLayer: {
        layerName: 'ku-swt-' + stage + '-data-access',
        compatibleRuntimes: ['nodejs20.x'],
        code: {
          assets: { 'nodejs/node_modules/data-access': { path: layerDir } },
        },
      },
    });
    const consumers = [
      ...Object.values(targets).map(([name]) => name),
      'WeatherFunction',
      'MedicalFunction',
    ];
    expect(Object.keys(config.functions).sort()).toEqual(
      [...consumers, 'AuthFunction', 'CoursesFunction', 'UserFunction'].sort(),
    );
    for (const [name, fn] of Object.entries(config.functions)) {
      const usesLayer = consumers.includes(name);
      expect(fn.layers).toEqual(usesLayer ? ['layer:DataAccessLayer'] : undefined);
      expect(fn.nodejs.esbuild?.external).toEqual(usesLayer ? ['data-access'] : undefined);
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
  for (const { handler, nodejs, layers } of Object.values(functions)) {
    if (!layers) continue;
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
    expect(Object.values(metafile.outputs)[0].imports).toContainEqual(
      expect.objectContaining({ path: expect.stringMatching(/^data-access\//), external: true }),
    );
  }
});
