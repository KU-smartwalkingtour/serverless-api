/**
 * #53 (D3, SR2, QR2.3): 함수별 IAM 최소 권한과 코드-IAM 교차 검증.
 *
 * - 조립 허용 목록(tests/architecture/dependency-rules.js의 ASSEMBLY)과 서비스·어댑터 코드에서 함수마다 필요한
 *   IAM 권한·환경 변수를 유도하고(tests/helpers/derive-function-iam.js), sst.config.ts의 함수별 선언과
 *   정확히 같은지 확인한다. 잉여 권한과 누락 권한을 모두 실패로 본다.
 * - 함수별 거부 조건(쓰기 금지 테이블, 와일드카드, 미사용 API 키 등)은 따로 명시해 검사한다.
 * - sst.config.ts는 AWS·SST 없이 평가한다. 배포 후 실제 AccessDenied 확인은 이 테스트로 대신할 수 없다.
 */
const fs = require('fs');
const path = require('path');
const { loadSstConfig } = require('../helpers/load-sst-config');
const { ASSEMBLY } = require('../architecture/dependency-rules');
const {
  PORT_RESOURCES,
  analyzeAdapter,
  awsAdaptersOf,
  usedMethodsOf,
  effectiveMethodsOf,
  METHOD_VARIANTS,
  wiredTablesOf,
  wiredTablePropsOf,
  requiredEnvOf,
  requiredGrantsOf,
  declaredGrantsOf,
  diff,
  portOfAdapter,
  assemblyFilesOf,
} = require('../helpers/derive-function-iam');

const ROOT = path.resolve(__dirname, '../..');
const USER_POOL_ARN = 'arn:aws:cognito-idp:ap-northeast-2:000000000000:userpool/user-pool-id';
const DOMAIN = {
  CourseCatalogFunction: 'course-catalog',
  UserActivityFunction: 'user-activity',
  IdentityFunction: 'identity',
  SafetyInfoFunction: 'safety-info',
  IdentityPostConfirmationFunction: 'identity-post-confirmation', // #58 · D11 가입 확인 트리거
};
const LEGACY_FUNCTIONS = [
  'AuthFunction',
  'CoursesFunction',
  'UserFunction',
  'WeatherFunction',
  'MedicalFunction',
];
const UNUSED_API_KEYS = ['DURUNUBI_SERVICE_KEY', 'SEOUL_TRAIL_API_KEY', 'AIRKOREA_API_KEY'];
const DYNAMO_WRITES = [
  'dynamodb:PutItem',
  'dynamodb:UpdateItem',
  'dynamodb:DeleteItem',
  'dynamodb:BatchWriteItem',
  'dynamodb:TransactWriteItems',
  'dynamodb:PartiQLInsert',
  'dynamodb:PartiQLUpdate',
  'dynamodb:PartiQLDelete',
];
const DYNAMO_ALL = [
  'dynamodb:GetItem',
  'dynamodb:BatchGetItem',
  'dynamodb:Query',
  'dynamodb:Scan',
  ...DYNAMO_WRITES,
];

/** 정책이 action을 resource에 허용하는지. 와일드카드 작업·리소스도 허용으로 본다(Allow 문만 쓴다). */
const glob = (pattern, value) =>
  new RegExp(
    `^${pattern
      .split('*')
      .map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
      .join('.*')}$`,
  ).test(value);
const allows = (fn, action, resource) =>
  fn.permissions.some(
    (s) => s.actions.some((a) => glob(a, action)) && s.resources.some((r) => glob(r, resource)),
  );
/** 자원(과 그 하위 GSI)에 허용된 작업 목록 */
const actionsOn = (fn, resource, { index = false } = {}) =>
  [
    ...new Set(
      fn.permissions
        .filter(({ resources }) =>
          resources.some((r) => (index ? r.startsWith(`${resource}/index/`) : r === resource)),
        )
        .flatMap(({ actions }) => actions),
    ),
  ].sort();

describe.each(['dev', 'production'])('%s stage', (stage) => {
  let config;
  let arns;
  let table;
  beforeAll(async () => {
    config = await loadSstConfig({
      stage,
      env: { KMA_API_KEY: 'kma-fixture', NMC_HOSPITAL_KEY: 'nmc-fixture' },
    });
    const { outputs, tables } = config;
    table = (key) =>
      key === 'safetyCache'
        ? tables.SafetyCacheTable.arn
        : `arn:aws:dynamodb:ap-northeast-2:*:table/${outputs.tables[key]}`;
    arns = { table, bucket: `arn:aws:s3:::${outputs.gpxBucket}`, userPool: USER_POOL_ARN };
  });

  describe('함수 목록과 공통 금지 사항', () => {
    test('Lambda는 도메인 4개와 가입 확인 트리거(#58)뿐이고 기존 5개 함수는 없다', () => {
      expect(Object.keys(config.functions).sort()).toEqual(Object.keys(DOMAIN).sort());
      for (const name of LEGACY_FUNCTIONS) expect(config.functions).not.toHaveProperty(name);
    });

    test.each(Object.keys(DOMAIN))('%s: 와일드카드 작업·자원이 없다', (name) => {
      for (const { actions, resources } of config.functions[name].permissions) {
        for (const action of actions) {
          expect(action).not.toContain('*'); // '*', 'dynamodb:*', 'cognito-idp:*', 'ses:*' 모두
          expect(action).not.toMatch(/^ses:/);
        }
        for (const resource of resources) {
          expect(resource).not.toBe('*');
          expect(resource).not.toMatch(/\/index\/\*$/);
          // 테이블 ARN의 계정 자리 '*'(운영 참조 테이블)와 GPX 버킷 객체 ARN의 '/*'만 허용한다.
          const rest = resource
            .replace('arn:aws:dynamodb:ap-northeast-2:*:', '')
            .replace(/^(arn:aws:s3:::[^/*]+)\/\*$/, '$1');
          expect(rest).not.toContain('*');
        }
      }
    });

    test.each(Object.keys(DOMAIN))('%s: 미사용 API 키 환경 변수가 없다', (name) => {
      for (const key of UNUSED_API_KEYS)
        expect(config.functions[name].environment).not.toHaveProperty(key);
    });

    test('sst.config.ts에 지운 공유 권한·환경 변수 블록과 미사용 API 키가 남지 않는다', () => {
      const source = fs.readFileSync(path.join(ROOT, 'sst.config.ts'), 'utf8');
      for (const word of [
        ...UNUSED_API_KEYS,
        ...LEGACY_FUNCTIONS,
        'dynamoDbPermissions',
        'coursesDynamoDbPermissions',
        'cognitoPermissions',
        'sesPermissions',
        's3Permissions',
        'commonEnv',
        'authEnv',
        'weatherEnv',
        'coursesEnv',
        'medicalEnv',
        'cognito-idp:*',
        'ses:SendEmail',
        'src/functions/auth/',
        'src/functions/courses/',
        'src/functions/user/',
        'src/functions/weather/',
        'src/functions/medical/',
      ])
        expect(source).not.toContain(word);
    });

    // #57: TransactWriteItems는 IAM 작업이 아니다. 트랜잭션은 항목별 PutItem·UpdateItem 권한으로 허가된다.
    test('어떤 함수에도 존재하지 않는 IAM 작업 TransactWriteItems를 선언하지 않는다', () => {
      for (const fn of Object.values(config.functions))
        expect(JSON.stringify(fn.permissions)).not.toContain('TransactWriteItems');
    });
  });

  describe('ASSEMBLY·코드에서 유도한 권한·환경 변수 = sst.config.ts 선언 (1:1)', () => {
    test.each(Object.entries(DOMAIN))('%s 의 IAM 권한이 정확히 같다', (name, svc) => {
      const required = requiredGrantsOf(svc, arns).grants;
      const declared = declaredGrantsOf(config.functions[name]);
      expect(diff(declared, required)).toEqual({ extra: [], missing: [] });
      expect(required.length).toBeGreaterThan(0);
    });

    test.each(Object.entries(DOMAIN))('%s 의 환경 변수 이름이 정확히 같다', (name, svc) => {
      expect(Object.keys(config.functions[name].environment).sort()).toEqual(requiredEnvOf(svc));
    });

    test.each(Object.entries(DOMAIN))('%s 의 핸들러는 ASSEMBLY의 조립 지점이다', (name, svc) => {
      const handler = config.functions[name].handler.replace(/\.handler$/, '.js');
      expect(handler).toBe(`services/${svc}/handler.js`);
      expect(Object.keys(ASSEMBLY)).toContain(handler);
    });

    test.each(Object.values(DOMAIN))(
      '%s: 권한을 유도한 Layer 어댑터는 모두 ASSEMBLY 허용 포트 안이다',
      (svc) => {
        const allowed = new Set(assemblyFilesOf(svc).flatMap((f) => ASSEMBLY[f].ports));
        for (const file of awsAdaptersOf(svc))
          if (file.startsWith('layers/')) expect(allowed).toContain(portOfAdapter(file));
      },
    );
  });

  describe('교차 검증은 잉여·누락 권한을 잡는다', () => {
    const withPermissions = (fn, permissions) => ({ ...fn, permissions });

    test('잉여 권한(CourseCatalog에 COURSE_DATA PutItem 추가)을 extra로 보고한다', () => {
      const fn = config.functions.CourseCatalogFunction;
      const extra = { actions: ['dynamodb:PutItem'], resources: [table('courseData')] };
      const result = diff(
        declaredGrantsOf(withPermissions(fn, [...fn.permissions, extra])),
        requiredGrantsOf('course-catalog', arns).grants,
      );
      expect(result).toEqual({ extra: [`dynamodb:PutItem ${table('courseData')}`], missing: [] });
    });

    test('누락 권한(Identity의 Cognito 관리자 권한 제거)을 missing으로 보고한다', () => {
      const fn = config.functions.IdentityFunction;
      const result = diff(
        declaredGrantsOf(
          withPermissions(
            fn,
            fn.permissions.filter(({ actions }) => !actions[0].startsWith('cognito-idp:')),
          ),
        ),
        requiredGrantsOf('identity', arns).grants,
      );
      expect(result).toEqual({
        extra: [],
        missing: [
          `cognito-idp:AdminConfirmSignUp ${USER_POOL_ARN}`,
          `cognito-idp:AdminDisableUser ${USER_POOL_ARN}`,
          `cognito-idp:AdminUpdateUserAttributes ${USER_POOL_ARN}`,
          `cognito-idp:AdminUserGlobalSignOut ${USER_POOL_ARN}`,
        ],
      });
    });

    test('GSI 와일드카드로 넓히면 extra로 보고한다', () => {
      const fn = config.functions.UserActivityFunction;
      const wide = { actions: ['dynamodb:Query'], resources: [`${table('userCourse')}/index/*`] };
      const { extra } = diff(
        declaredGrantsOf(withPermissions(fn, [...fn.permissions, wide])),
        requiredGrantsOf('user-activity', arns).grants,
      );
      expect(extra).toEqual([`dynamodb:Query ${table('userCourse')}/index/*`]);
    });
  });

  describe('CourseCatalogFunction', () => {
    const fn = () => config.functions.CourseCatalogFunction;

    test.each(DYNAMO_WRITES)('COURSE_DATA에 %s 를 허용하지 않는다 (QR2.3)', (action) => {
      expect(allows(fn(), action, table('courseData'))).toBe(false);
      expect(allows(fn(), action, `${table('courseData')}/index/any`)).toBe(false);
    });

    test('USER_TABLE·AUTH_DATA·SAFETY_CACHE·Cognito 권한이 없다', () => {
      for (const key of ['user', 'authData', 'safetyCache'])
        for (const action of DYNAMO_ALL) {
          expect(allows(fn(), action, table(key))).toBe(false);
          expect(allows(fn(), action, `${table(key)}/index/any`)).toBe(false);
        }
      expect(JSON.stringify(fn().permissions)).not.toContain('cognito-idp');
    });

    test('USER_COURSE는 기본 테이블 UpdateItem 단독이다 (#55, D13: recordRecent returnRecord:false)', () => {
      expect(actionsOn(fn(), table('userCourse'))).toEqual(['dynamodb:UpdateItem']);
      expect(actionsOn(fn(), table('userCourse'), { index: true })).toEqual([]);
      for (const action of DYNAMO_ALL.filter((a) => a !== 'dynamodb:UpdateItem')) {
        expect(allows(fn(), action, table('userCourse'))).toBe(false);
        expect(allows(fn(), action, `${table('userCourse')}/index/any`)).toBe(false);
      }
      expect(fn().permissions).toContainEqual({
        actions: ['dynamodb:UpdateItem'],
        resources: [table('userCourse')],
      });
      expect(fn().environment.USER_COURSE_TABLE_NAME).toBe(config.outputs.tables.userCourse);
    });
  });

  describe('SafetyInfoFunction', () => {
    const fn = () => config.functions.SafetyInfoFunction;

    test('SAFETY_CACHE의 GetItem·PutItem만 허용한다', () => {
      expect(fn().permissions).toEqual([
        { actions: ['dynamodb:GetItem', 'dynamodb:PutItem'], resources: [table('safetyCache')] },
      ]);
    });

    test('COURSE_DATA·USER_TABLE·USER_COURSE·AUTH_DATA·S3·Cognito 권한이 없다', () => {
      for (const key of ['courseData', 'user', 'userCourse', 'authData'])
        for (const action of DYNAMO_ALL) expect(allows(fn(), action, table(key))).toBe(false);
      const json = JSON.stringify(fn().permissions);
      expect(json).not.toContain('s3:');
      expect(json).not.toContain('cognito-idp');
    });
  });

  describe('UserActivityFunction', () => {
    const fn = () => config.functions.UserActivityFunction;

    test('COURSE_DATA 쓰기와 Scan을 허용하지 않는다', () => {
      for (const action of [...DYNAMO_WRITES, 'dynamodb:Scan', 'dynamodb:Query'])
        expect(allows(fn(), action, table('courseData'))).toBe(false);
      expect(actionsOn(fn(), table('courseData'))).toEqual([
        'dynamodb:BatchGetItem',
        'dynamodb:GetItem',
      ]);
    });

    test('USER_COURSE는 기본 테이블 쓰기·읽기와 두 GSI Query만, 기본 테이블 Query는 없다', () => {
      expect(actionsOn(fn(), table('userCourse'))).toEqual([
        'dynamodb:DeleteItem',
        'dynamodb:GetItem',
        'dynamodb:PutItem',
        'dynamodb:UpdateItem',
      ]);
      expect(actionsOn(fn(), table('userCourse'), { index: true })).toEqual(['dynamodb:Query']);
    });

    test('AUTH_DATA·SAFETY_CACHE·S3·Cognito 권한이 없다', () => {
      for (const key of ['authData', 'safetyCache'])
        for (const action of DYNAMO_ALL) expect(allows(fn(), action, table(key))).toBe(false);
      const json = JSON.stringify(fn().permissions);
      expect(json).not.toContain('s3:');
      expect(json).not.toContain('cognito-idp');
    });
  });

  describe('IdentityFunction', () => {
    const fn = () => config.functions.IdentityFunction;

    test('COURSE_DATA·SAFETY_CACHE·S3 권한이 없다', () => {
      for (const key of ['courseData', 'safetyCache'])
        for (const action of DYNAMO_ALL) expect(allows(fn(), action, table(key))).toBe(false);
      expect(JSON.stringify(fn().permissions)).not.toContain('s3:');
    });

    test('USER_COURSE는 기본 테이블 Query(getCounts·탈퇴 정리)와 BatchWriteItem(#59 탈퇴 정리)만, GSI는 없다', () => {
      expect(actionsOn(fn(), table('userCourse'))).toEqual([
        'dynamodb:BatchWriteItem',
        'dynamodb:Query',
      ]);
      expect(actionsOn(fn(), table('userCourse'), { index: true })).toEqual([]);
      for (const action of DYNAMO_WRITES.filter((a) => a !== 'dynamodb:BatchWriteItem'))
        expect(allows(fn(), action, table('userCourse'))).toBe(false);
    });

    // #60: 비밀번호 행(PASSWORD_ITEM) 읽기가 없어져 GetItem을 뺐다. 탈퇴의 레거시 토큰 폐기만 남는다.
    test('AUTH_DATA는 과도기 Query·UpdateItem만, GSI는 없다', () => {
      expect(actionsOn(fn(), table('authData'))).toEqual(['dynamodb:Query', 'dynamodb:UpdateItem']);
      expect(actionsOn(fn(), table('authData'), { index: true })).toEqual([]);
    });

    test('Cognito는 User Pool ARN의 관리자 API 4개만 (가입 확인 2개, #59 탈퇴 계정 차단 2개)', () => {
      const cognito = fn().permissions.filter(({ actions }) =>
        actions.some((a) => a.startsWith('cognito-idp:')),
      );
      expect(cognito).toEqual([
        {
          actions: [
            'cognito-idp:AdminConfirmSignUp',
            'cognito-idp:AdminUpdateUserAttributes',
            'cognito-idp:AdminDisableUser',
            'cognito-idp:AdminUserGlobalSignOut',
          ],
          resources: [USER_POOL_ARN],
        },
      ]);
    });
  });
});

describe('유도 규칙의 근거도 코드와 맞는다', () => {
  test('조립 코드의 tableName: TABLES.X가 PORT_RESOURCES의 테이블과 같다', () => {
    for (const svc of ['course-catalog', 'user-activity', 'identity']) {
      const wired = wiredTablesOf(svc);
      for (const file of awsAdaptersOf(svc).filter((f) => f.includes('/dynamo/'))) {
        const adapter = path.basename(file, '.js');
        expect([svc, adapter, wired[adapter]]).toEqual([
          svc,
          adapter,
          PORT_RESOURCES[portOfAdapter(file)].table,
        ]);
      }
    }
  });

  test('PORT_RESOURCES의 GSI 이름은 어댑터 코드와 dev 테이블 정의에 실제로 있다', async () => {
    const { tables } = await loadSstConfig();
    const tableOf = { user: 'UserTable', userCourse: 'UserCourseTable' };
    for (const [port, { table, indexes }] of Object.entries(PORT_RESOURCES)) {
      if (!indexes) continue;
      const { literals } = analyzeAdapter(
        `layers/data-access/nodejs/adapters/dynamo/Dynamo${port}.js`,
      );
      for (const index of indexes) {
        expect(literals).toContain(index);
        expect(Object.keys(tables[tableOf[table]].args.globalIndexes)).toContain(index);
      }
    }
  });

  test('Identity는 UserCourseStore 중 getCounts와 removeAllForUser(#59)만 부른다', () => {
    expect(usedMethodsOf('identity', 'UserCourseStore')).toEqual(['getCounts', 'removeAllForUser']);
  });

  test('CourseCatalog는 recordRecent를 returnRecord:false로만 불러 조건부 Update 경로만 따라간다 (#55)', () => {
    expect(usedMethodsOf('course-catalog', 'UserCourseStore')).toEqual(['recordRecent']);
    expect(effectiveMethodsOf('course-catalog', 'UserCourseStore')).toEqual(['#updateRecent']);
    // UserActivity(PUT recent-courses)는 기본 호출이라 전체 경로(UpdateItem + GetItem)다.
    expect(effectiveMethodsOf('user-activity', 'UserCourseStore')).toContain('recordRecent');
  });

  test('METHOD_VARIANTS의 경로 메서드는 어댑터에 있고, 그 Command는 원래 메서드의 부분집합이다', () => {
    for (const [port, variants] of Object.entries(METHOD_VARIANTS)) {
      const { methods } = analyzeAdapter(
        `layers/data-access/nodejs/adapters/dynamo/Dynamo${port}.js`,
      );
      for (const [method, { method: narrowed }] of Object.entries(variants)) {
        expect(methods[narrowed]?.length).toBeGreaterThan(0);
        for (const command of methods[narrowed]) expect(methods[method]).toContainEqual(command);
      }
    }
    const { methods } = analyzeAdapter(
      'layers/data-access/nodejs/adapters/dynamo/DynamoUserCourseStore.js',
    );
    expect(methods['#updateRecent']).toEqual([
      { command: 'UpdateCommand', indexes: null, tableProp: 'tableName' },
    ]);
    expect(methods.recordRecent.map(({ command }) => command).sort()).toEqual([
      'GetCommand',
      'UpdateCommand',
    ]);
  });

  test('어댑터 메서드의 Command는 this 호출을 따라가 읽는다', () => {
    const { methods } = analyzeAdapter(
      'layers/data-access/nodejs/adapters/dynamo/DynamoUserCourseStore.js',
    );
    const query = { command: 'QueryCommand', tableProp: 'tableName' };
    expect(methods.getCounts).toEqual([{ ...query, indexes: null }]);
    expect(methods.listSaved).toEqual([{ ...query, indexes: 'dynamic' }]);
    expect(methods.remove).toEqual([
      { command: 'DeleteCommand', indexes: null, tableProp: 'tableName' },
    ]);
    const profile = analyzeAdapter(
      'layers/data-access/nodejs/adapters/dynamo/DynamoUserProfileStore.js',
    );
    expect(profile.methods.findByEmail).toEqual([
      { command: 'QueryCommand', indexes: ['EmailIndex'], tableProp: 'tableName' },
    ]);
  });

  test('#57 TransactWriteCommand는 항목별 Put·Update로 펼치고, TableName 속성으로 테이블을 고른다', () => {
    const { methods } = analyzeAdapter(
      'layers/data-access/nodejs/adapters/dynamo/DynamoWalkLog.js',
    );
    const byTable = (list) =>
      list.map(({ command, tableProp }) => `${command} ${tableProp}`).sort();
    expect(byTable(methods.recordOnce)).toEqual([
      'GetCommand legacyTableName',
      'GetCommand tableName',
      'GetCommand tableName',
      'PutCommand tableName',
      'UpdateCommand tableName',
    ]);
    expect(byTable(methods.getStats)).toEqual([
      'GetCommand legacyTableName',
      'GetCommand tableName',
    ]);
    expect(methods.recordOnce.map(({ command }) => command)).not.toContain('TransactWriteCommand');
  });

  test('#57 조립 코드의 legacyTableName: TABLES.X가 PORT_RESOURCES.tableProps와 같다', () => {
    for (const svc of ['course-catalog', 'user-activity', 'identity']) {
      const wired = wiredTablePropsOf(svc);
      for (const file of awsAdaptersOf(svc).filter((f) => f.includes('/dynamo/'))) {
        const adapter = path.basename(file, '.js');
        const { tableProps = {} } = PORT_RESOURCES[portOfAdapter(file)];
        const { tableName, ...rest } = wired[adapter] ?? {};
        expect([svc, adapter, rest]).toEqual([svc, adapter, tableProps]);
      }
    }
    expect(wiredTablePropsOf('user-activity').DynamoWalkLog).toEqual({
      tableName: 'userCourse',
      legacyTableName: 'user',
    });
  });
});
