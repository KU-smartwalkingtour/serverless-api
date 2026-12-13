/**
 * #50 (D7, P1 명세 6절): 의존성 린트와 서비스별 조립 가능 어댑터 목록 검사.
 * 규칙은 ./dependency-rules.js. 기존 CI가 Jest를 실행하므로 워크플로는 바꾸지 않는다.
 */
const fs = require('fs');
const path = require('path');
const {
  ROOT,
  ASSEMBLY,
  ADAPTER_IMPORT_EXCEPTIONS,
  scanSource,
  check,
  scopeFiles,
  makeContext,
} = require('./dependency-rules');

const DYNAMO = (name) => `data-access/adapters/dynamo/${name}`;
const handlerWith = (...adapters) =>
  adapters.map((a, i) => `const A${i} = require('${DYNAMO(a)}');`).join('\n');

describe('저장소 전체', () => {
  test('현재 코드는 규칙을 모두 지킨다', () => {
    expect(check({ files: scopeFiles() })).toEqual([]);
  });

  test('조립 지점 목록의 파일이 모두 있다', () => {
    const missing = Object.keys(ASSEMBLY).filter((f) => !fs.existsSync(path.join(ROOT, f)));
    expect(missing).toEqual([]);
  });

  test('예외로 둔 어댑터 import가 아직 실제로 있다 (불필요한 예외를 남기지 않는다)', () => {
    const ctx = makeContext();
    for (const [file, target] of ADAPTER_IMPORT_EXCEPTIONS)
      expect(ctx.scan(file).specs.map((s) => ctx.resolve(file, s))).toContain(target);
  });

  // #52(D1): 허용 목록이 실제 조립보다 넓으면 함수별 IAM(SR2)과 어긋나므로, 도메인 핸들러 4개는 정확히 같아야 한다.
  test.each([
    ['services/course-catalog/handler.js', ['CourseStore', 'GpxStore', 'UserCourseStore']],
    [
      'services/user-activity/handler.js',
      ['CourseStore', 'UserCourseStore', 'WalkLog', 'UserLocationStore'],
    ],
    ['services/identity/handler.js', ['UserProfileStore', 'UserCourseStore', 'AuthTokenStore']],
    ['services/identity-post-confirmation/handler.js', ['UserProfileStore']], // #58 · D11
    ['services/safety-info/handler.js', []],
  ])('%s 허용 목록은 실제로 직접 조립하는 Layer 포트와 같다', (file, expected) => {
    const ctx = makeContext();
    const assembled = ctx
      .scan(file)
      .specs.map((spec) => ctx.resolve(file, spec))
      .filter((dep) => dep.startsWith('layers/data-access/nodejs/adapters/'))
      .map((dep) => path.basename(dep, '.js').replace(/^(Dynamo|InMemory|S3)/, ''));
    expect(assembled.sort()).toEqual([...expected].sort());
    // safety-info 핸들러는 providers.js를 거쳐 SafetyCache를 조립한다.
    const allowed = file.includes('safety-info') ? [] : ASSEMBLY[file].ports;
    expect([...allowed].sort()).toEqual([...expected].sort());
  });

  test('검사 범위에 도메인 서비스 4개의 핸들러가 들어 있다', () => {
    const files = scopeFiles();
    for (const svc of [
      'course-catalog',
      'user-activity',
      'identity',
      'identity-post-confirmation', // #58 · D11 가입 확인 트리거
      'safety-info',
    ])
      expect(files).toContain(`services/${svc}/handler.js`);
  });

  // #53(D3): 기존 5개 Lambda의 핸들러와 그 임시 예외(특히 User 핸들러의 7개 포트 혼합)를 지웠다.
  test('조립 지점은 도메인 서비스 4개뿐이고 src/functions에는 상태·문서 핸들러만 남는다', () => {
    expect(Object.keys(ASSEMBLY).sort()).toEqual([
      'services/course-catalog/handler.js',
      'services/identity-post-confirmation/handler.js',
      'services/identity/handler.js',
      'services/safety-info/handler.js',
      'services/safety-info/providers.js',
      'services/user-activity/handler.js',
    ]);
    expect(scopeFiles().filter((f) => f.startsWith('src/functions/'))).toEqual([
      'src/functions/docs/index.js',
      'src/functions/docs/json.js',
      'src/functions/health/index.js',
    ]);
  });

  test('어댑터 import 예외는 P4 범위의 safety-info cacheKeys → KmaAdapter 하나뿐이다', () => {
    expect(ADAPTER_IMPORT_EXCEPTIONS).toEqual([
      [
        'services/safety-info/resilience/cacheKeys.js',
        'services/safety-info/adapters/kma/KmaAdapter.js',
      ],
    ]);
  });
});

describe('import 읽기', () => {
  test('주석과 문자열 안의 require는 import로 세지 않는다', () => {
    const { specs, dynamic } = scanSource(`
      // const axios = require('axios');
      /* import { S3Client } from '@aws-sdk/client-s3'; require(x) */
      const msg = "require('@aws-sdk/client-dynamodb')";
      const tpl = \`import('axios')\`;
      const re = /require\\('axios'\\)/;
      const { a } = require('./real');
    `);
    expect(specs).toEqual(['./real']);
    expect(dynamic).toEqual([]);
  });

  test('템플릿 리터럴 ${...} 안의 실제 require/import는 읽고, 글자일 뿐인 것은 무시한다', () => {
    const { specs, dynamic } = scanSource(
      "const a = `${require('axios')}`;\n" +
        "const b = `x ${`${await import('@aws-sdk/client-s3')}`} y`;\n" +
        "const c = `require('ignored') ${'import(\"ignored\")'}`;\n" +
        'const d = `${require(name)}`;',
    );
    expect(specs).toEqual(['axios', '@aws-sdk/client-s3']);
    expect(dynamic).toEqual(['require(비문자열)']);
  });

  test('require.resolve, 객체 키, 다른 객체의 require 속성은 로드가 아니다', () => {
    const { specs, dynamic } = scanSource(
      "require.resolve('./x'); const o = { require: 1 }; o.require; class A { require() {} }",
    );
    expect(specs).toEqual([]);
    expect(dynamic).toEqual([]);
  });

  test('ES import, export from, 표현식 없는 템플릿 문자열도 읽는다', () => {
    const { specs } = scanSource(`
      import axios from 'axios';
      import 'side-effect';
      import { x,
        y } from './multi';
      export { z } from './re-export';
      const c = require(\`@aws-sdk/client-s3\`);
      const lazy = await import('./lazy');
    `);
    expect(specs).toEqual([
      'axios',
      'side-effect',
      './multi',
      './re-export',
      '@aws-sdk/client-s3',
      './lazy',
    ]);
  });

  test.each([
    ["require('data-access/adapters/dynamo/' + name)", 'require(비문자열)'],
    ['require(`data-access/adapters/dynamo/${name}`)', 'require(비문자열)'],
    ['const r = require; r("axios")', 'require 참조'],
    ["const load = { require }; load.require('axios')", 'require 참조'],
    ["module['require']('axios')", 'require'],
    ['require()', 'require(비문자열)'],
    ['await import(modName)', 'import(비문자열)'],
    ["module.require('axios')", 'module.require'],
    ["require('module').createRequire(__filename)('axios')", 'createRequire'],
    ['eval("require(\'axios\')")', 'eval'],
    ["new Function('return require')()", 'Function'],
    ['process.mainModule.require("axios")', 'mainModule'],
  ])('동적 로드 %s 를 잡는다', (src, kind) => {
    expect(scanSource(src).dynamic).toContain(kind);
  });
});

/** [설명, 가상 파일, 기대 위반 문구 일부] */
const VIOLATIONS = [
  [
    '안전정보 핸들러가 코스 어댑터를 조립',
    { 'services/safety-info/handler.js': handlerWith('DynamoSafetyCache', 'DynamoCourseStore') },
    '조립 가능 목록 밖 어댑터: DynamoCourseStore (CourseStore)',
  ],
  [
    '로그인 유스케이스가 AWS SDK를 직접 import',
    {
      'services/identity/application/login.js':
        "const { CognitoIdentityProviderClient } = require('@aws-sdk/client-cognito-identity-provider');",
    },
    'domain·application은 @aws-sdk/client-cognito-identity-provider를 쓰지 않는다',
  ],
  [
    'domain이 ES import로 axios 사용',
    { 'services/course-catalog/domain/x.js': "import axios from 'axios';" },
    'domain·application은 axios를 쓰지 않는다',
  ],
  [
    'application이 다른 로컬 파일을 거쳐 S3 SDK에 닿음',
    {
      'src/utils/s3.js': "module.exports = require('@aws-sdk/client-s3');",
      'services/course-catalog/application/gpx.js': "require('../../../src/utils/s3');",
    },
    '@aws-sdk/client-s3를 쓰지 않는다 (경유: src/utils/s3.js)',
  ],
  [
    'application이 상대 경로로 Layer 어댑터 import',
    {
      'services/course-catalog/application/x.js':
        "require('../../../layers/data-access/nodejs/adapters/dynamo/DynamoCourseStore');",
    },
    '순수 계층에서 구체 어댑터 import: layers/data-access/nodejs/adapters/dynamo/DynamoCourseStore.js',
  ],
  [
    'application이 data-access 경로로 Layer 어댑터 import',
    { 'services/user-activity/application/x.js': `require('${DYNAMO('DynamoWalkLog')}');` },
    '순수 계층에서 구체 어댑터 import',
  ],
  [
    '핸들러가 아닌 서비스 파일이 어댑터를 조립',
    {
      'services/course-catalog/wiring.js': `const { DynamoCourseStore } = require('${DYNAMO('DynamoCourseStore')}');`,
    },
    '조립 지점(핸들러) 밖에서 구체 어댑터 import: layers/data-access/nodejs/adapters/dynamo/DynamoCourseStore.js',
  ],
  [
    '조립 지점 밖 서비스 파일이 AWS SDK import',
    { 'services/user-activity/wiring.js': "require('@aws-sdk/lib-dynamodb');" },
    '@aws-sdk/lib-dynamodb는 조립 지점이나 adapters/에서만 import한다',
  ],
  [
    'application이 조립 지점을 import해 어댑터를 간접 사용',
    { 'services/safety-info/application/x.js': "require('../providers');" },
    '순수 계층에서 조립 지점 import: services/safety-info/providers.js',
  ],
  [
    '핸들러가 다른 서비스의 조립 지점을 거쳐 목록 밖 포트 조립',
    { 'services/user-activity/handler.js': "require('../safety-info/providers');" },
    'services/safety-info/providers.js를 거쳐 목록 밖 포트·서비스 조립: SafetyCache, safety-info',
  ],
  [
    '핸들러가 다른 서비스의 로컬 어댑터 import',
    { 'services/user-activity/handler.js': "require('../safety-info/adapters/kma/KmaAdapter');" },
    '다른 서비스(safety-info)의 어댑터 import',
  ],
  [
    '포트를 알 수 없는 어댑터',
    { 'services/identity/handler.js': handlerWith('DynamoFooStore') },
    '포트를 알 수 없는 어댑터',
  ],
  [
    'Identity가 UserCourseStore의 쓰기 메서드 호출',
    {
      'services/identity/application/x.js':
        'module.exports = ({ userCourseStore }) => userCourseStore.save({ userId, courseId });',
    },
    'Identity는 UserCourseStore.save를 쓰지 않는다',
  ],
  [
    'Identity가 UserCourseStore를 계산된 이름으로 접근',
    {
      'services/identity/application/x.js':
        "module.exports = ({ userCourseStore }) => userCourseStore['listSaved']();",
    },
    'userCourseStore[...] 계산된 접근 금지',
  ],
  [
    'Identity 핸들러가 걷기 기록 저장소 조립',
    { 'services/identity/handler.js': handlerWith('DynamoUserProfileStore', 'DynamoWalkLog') },
    '조립 가능 목록 밖 어댑터: DynamoWalkLog (WalkLog)',
  ],
  [
    'Identity 핸들러가 코스 저장소 조립',
    { 'services/identity/handler.js': handlerWith('DynamoUserProfileStore', 'DynamoCourseStore') },
    '조립 가능 목록 밖 어댑터: DynamoCourseStore (CourseStore)',
  ],
  [
    'Identity 핸들러가 위치 저장소 조립',
    { 'services/identity/handler.js': handlerWith('DynamoUserLocationStore') },
    '조립 가능 목록 밖 어댑터: DynamoUserLocationStore (UserLocationStore)',
  ],
  [
    'user-activity 핸들러가 프로필 저장소 조립',
    { 'services/user-activity/handler.js': handlerWith('DynamoWalkLog', 'DynamoUserProfileStore') },
    '조립 가능 목록 밖 어댑터: DynamoUserProfileStore (UserProfileStore)',
  ],
  [
    'user-activity 핸들러가 토큰 저장소 조립',
    { 'services/user-activity/handler.js': handlerWith('DynamoAuthTokenStore') },
    '조립 가능 목록 밖 어댑터: DynamoAuthTokenStore (AuthTokenStore)',
  ],
  [
    'user-activity 핸들러가 토큰 저장소 조립',
    { 'services/user-activity/handler.js': handlerWith('DynamoAuthTokenStore') },
    '조립 가능 목록 밖 어댑터: DynamoAuthTokenStore (AuthTokenStore)',
  ],
  [
    'user-activity 핸들러가 identity의 Cognito 어댑터 import',
    {
      'services/user-activity/handler.js':
        "require('../identity/adapters/cognito/CognitoIdentityProvider');",
    },
    '다른 서비스(identity)의 어댑터 import',
  ],
  // #55 · D13: CourseCatalog는 UserCourseStore 중 recordRecent만 부른다(Identity의 getCounts 제한과 대칭).
  ...[
    'save',
    'remove',
    'removeRecent',
    'listSaved',
    'listRecent',
    'getCounts',
    'removeAllForUser',
  ].map((method) => [
    `CourseCatalog가 UserCourseStore.${method} 호출`,
    {
      'services/course-catalog/application/x.js': `module.exports = ({ userCourseStore }) => userCourseStore.${method}({ userId: 'u' });`,
    },
    `CourseCatalog는 UserCourseStore.${method}를 쓰지 않는다 (recordRecent만 허용)`,
  ]),
  [
    'CourseCatalog가 UserCourseStore를 계산된 이름으로 접근',
    {
      'services/course-catalog/application/x.js':
        "module.exports = ({ userCourseStore }) => userCourseStore['recordRecent']({});",
    },
    'userCourseStore[...] 계산된 접근 금지',
  ],
  [
    'CourseCatalog가 UserCourseStore를 구조 분해해 목록 메서드 사용',
    {
      'services/course-catalog/application/x.js':
        'module.exports = ({ userCourseStore }) => { const { listRecent } = userCourseStore; return listRecent(); };',
    },
    'CourseCatalog는 UserCourseStore.listRecent를 쓰지 않는다',
  ],
  [
    'CourseCatalog 핸들러가 UserCourseStore 쓰기 메서드 호출',
    {
      'services/course-catalog/handler.js': `${handlerWith('DynamoUserCourseStore')}\nconst userCourseStore = new A0.DynamoUserCourseStore({}); userCourseStore.save({});`,
    },
    'CourseCatalog는 UserCourseStore.save를 쓰지 않는다',
  ],
  [
    'course-catalog 핸들러가 걷기 기록 저장소 조립',
    { 'services/course-catalog/handler.js': handlerWith('DynamoWalkLog') },
    '조립 가능 목록 밖 어댑터: DynamoWalkLog (WalkLog)',
  ],
  [
    'Identity 핸들러가 UserCourseStore 쓰기 메서드 호출',
    {
      'services/identity/handler.js': `${handlerWith('DynamoUserCourseStore')}\nconst userCourseStore = new A0.DynamoUserCourseStore({}); userCourseStore.recordRecent({});`,
    },
    'Identity는 UserCourseStore.recordRecent를 쓰지 않는다',
  ],
  [
    'SafetyInfo 핸들러가 비밀번호 저장소 조립',
    {
      'services/safety-info/handler.js': handlerWith('DynamoSafetyCache', 'DynamoAuthTokenStore'),
    },
    '조립 가능 목록 밖 어댑터: DynamoAuthTokenStore (AuthTokenStore)',
  ],
  [
    '확정되지 않은 이름의 포트 어댑터',
    { 'services/user-activity/handler.js': handlerWith('DynamoPasswordStore') },
    '포트를 알 수 없는 어댑터',
  ],
  [
    'course-catalog 핸들러가 프로필 어댑터 조립',
    {
      'services/course-catalog/handler.js': handlerWith(
        'DynamoCourseStore',
        'DynamoUserProfileStore',
      ),
    },
    '조립 가능 목록 밖 어댑터: DynamoUserProfileStore (UserProfileStore)',
  ],
  ...['courses', 'user', 'auth', 'weather', 'medical'].map((fn) => [
    `지운 기존 ${fn} 핸들러 경로가 다시 생겨 어댑터를 조립 (#53: 예외 없음)`,
    { [`src/functions/${fn}/index.js`]: handlerWith('DynamoCourseStore') },
    `src/functions/${fn}/index.js: 조립 지점(핸들러) 밖에서 구체 어댑터 import`,
  ]),
  [
    '지운 기존 Weather 핸들러 경로가 다시 생겨 safety-info 조립 지점 사용',
    { 'src/functions/weather/index.js': "require('../../../services/safety-info/providers');" },
    'src/functions/weather/index.js: 조립 지점 밖에서 조립 지점 import: services/safety-info/providers.js',
  ],
  [
    '목록에 없는 src/functions 핸들러가 어댑터 조립',
    { 'src/functions/health/index.js': handlerWith('DynamoCourseStore') },
    '조립 지점(핸들러) 밖에서 구체 어댑터 import',
  ],
  [
    '핸들러의 동적 require로 목록 검사 우회',
    {
      'services/safety-info/handler.js':
        "const name = 'DynamoCourseStore'; require('data-access/adapters/dynamo/' + name);",
    },
    '동적 로드 금지 (require(비문자열))',
  ],
  [
    '어댑터가 다른 서비스의 어댑터 import',
    {
      'services/safety-info/adapters/x/X.js':
        "require('../../../identity/adapters/cognito/CognitoIdentityProvider');",
    },
    '다른 위치의 어댑터 import',
  ],
  [
    'Layer 포트가 SDK import',
    { 'layers/data-access/nodejs/ports/X.js': "require('@aws-sdk/lib-dynamodb');" },
    'domain·application은 @aws-sdk/lib-dynamodb를 쓰지 않는다',
  ],
];

VIOLATIONS.push(
  [
    'domain이 템플릿 리터럴 안에서 axios require',
    { 'services/course-catalog/domain/x.js': "module.exports = `${require('axios').name}`;" },
    'domain·application은 axios를 쓰지 않는다',
  ],
  [
    '핸들러가 src/utils의 재수출로 어댑터 조립 우회',
    {
      'src/utils/stores.js':
        "module.exports = require('data-access/adapters/dynamo/DynamoCourseStore');",
      'services/safety-info/handler.js': "const { DynamoCourseStore } = require('utils/stores');",
    },
    'services/safety-info/handler.js: 다른 파일을 거쳐 구체 어댑터 import 금지: layers/data-access/nodejs/adapters/dynamo/DynamoCourseStore.js (경유: src/utils/stores.js)',
  ],
  [
    '재수출 파일 자체도 조립 지점 밖 어댑터 import로 걸림',
    {
      'src/utils/stores.js':
        "export { DynamoCourseStore } from 'data-access/adapters/dynamo/DynamoCourseStore';",
    },
    'src/utils/stores.js: 조립 지점(핸들러) 밖에서 구체 어댑터 import',
  ],
  [
    '허용 포트라도 다른 파일을 거친 조립은 금지',
    {
      'services/course-catalog/stores.js':
        "module.exports = require('../../layers/data-access/nodejs/adapters/dynamo/DynamoCourseStore');",
      'services/course-catalog/handler.js': "require('./stores');",
    },
    'services/course-catalog/handler.js: 다른 파일을 거쳐 구체 어댑터 import 금지',
  ],
  [
    '핸들러가 중간 파일을 거쳐 다른 조립 지점 import',
    {
      'src/utils/providers.js': "module.exports = require('../../services/safety-info/providers');",
      'services/course-catalog/handler.js': "require('../../src/utils/providers');",
    },
    'services/course-catalog/handler.js: 다른 파일을 거쳐 조립 지점 import 금지: services/safety-info/providers.js',
  ],
  [
    'Identity가 UserCourseStore를 구조 분해해 쓰기 메서드 사용',
    {
      'services/identity/application/x.js':
        'module.exports = ({ userCourseStore }) => { const { listSaved } = userCourseStore; return listSaved(); };',
    },
    'Identity는 UserCourseStore.listSaved를 쓰지 않는다',
  ],
);

describe('위반 사례는 검사에 걸린다', () => {
  test.each(VIOLATIONS)('%s', (_name, overlay, expected) => {
    const result = check({ overlay });
    expect(result.join('\n')).toContain(expected);
  });
});

const ALLOWED = [
  [
    'Identity 핸들러가 프로필·UserCourseStore·토큰·비밀번호 저장소와 Cognito IdentityProvider 조립',
    {
      'services/identity/handler.js': `${handlerWith(
        'DynamoUserProfileStore',
        'DynamoUserCourseStore',
        'DynamoAuthTokenStore',
      )}\nrequire('./adapters/cognito/CognitoIdentityProvider');`,
    },
  ],
  [
    'user-activity 핸들러가 코스·개인 코스·걷기 기록·위치 저장소 조립',
    {
      'services/user-activity/handler.js': handlerWith(
        'DynamoCourseStore',
        'DynamoUserCourseStore',
        'DynamoWalkLog',
        'DynamoUserLocationStore',
      ),
    },
  ],
  [
    'course-catalog 핸들러가 CourseStore와 S3 GpxStore 조립',
    {
      'services/course-catalog/handler.js':
        "require('data-access/adapters/dynamo/DynamoCourseStore'); require('data-access/adapters/s3/S3GpxStore');",
    },
  ],
  [
    'course-catalog 핸들러가 CourseStore·GpxStore·UserCourseStore(recordRecent) 조립 (#55)',
    {
      'services/course-catalog/handler.js': handlerWith(
        'DynamoCourseStore',
        'DynamoUserCourseStore',
      ),
      'services/course-catalog/application/x.js':
        "module.exports = ({ userCourseStore }) => userCourseStore.recordRecent({ userId: 'u', courseId: 'c', viewedAt: 't', returnRecord: false });",
    },
  ],
  [
    'Identity 핸들러가 프로필과 UserCourseStore(getCounts)를 조립',
    {
      'services/identity/handler.js': handlerWith(
        'DynamoUserProfileStore',
        'DynamoUserCourseStore',
      ),
      'services/identity/application/getProfile.js':
        'module.exports = ({ userProfileStore, userCourseStore }) => async (id) => ({ ...(await userProfileStore.get(id)), ...(await userCourseStore.getCounts({ userId: id })) });',
    },
  ],
  [
    'SafetyInfo 핸들러가 safety-info 조립 지점 사용',
    { 'services/safety-info/handler.js': "require('./providers');" },
  ],
  [
    '도메인 Lambda 핸들러가 AWS SDK 클라이언트를 만들어 어댑터에 주입',
    {
      'services/course-catalog/handler.js': `require('@aws-sdk/lib-dynamodb');\n${handlerWith('DynamoCourseStore')}`,
    },
  ],
  [
    'application의 주석·문자열에 SDK 이름이 있어도 통과',
    {
      'services/user-activity/application/x.js':
        "// require('@aws-sdk/client-dynamodb')\n/* import axios from 'axios' */\nconst hint = \"require('axios')\";\nconst { ServerError } = require('../../../src/utils/error');",
    },
  ],
  [
    'Layer 어댑터끼리 공용 코드와 포트 사용',
    {
      'layers/data-access/nodejs/adapters/dynamo/DynamoX.js':
        "require('@aws-sdk/lib-dynamodb'); require('../../shared/errors'); require('../../ports/SafetyCache');",
    },
  ],
];

describe('허용 사례는 통과한다', () => {
  test.each(ALLOWED)('%s', (_name, overlay) => {
    expect(check({ overlay })).toEqual([]);
  });
});
