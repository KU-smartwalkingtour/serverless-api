/**
 * #53 (D3, SR2): 조립 허용 목록(ASSEMBLY)과 코드에서 함수별로 필요한 IAM 권한·환경 변수를 유도한다.
 * tests/infra/function-iam.test.js가 이 결과를 sst.config.ts의 함수별 선언과 1:1로 대조한다.
 *
 * 유도 순서(모두 AST로 읽고 AWS·SST는 부르지 않는다):
 * 1. 서비스의 조립 지점(ASSEMBLY 중 services/<svc>/)이 직접 import하는 구체 어댑터를 찾는다.
 * 2. 서비스 코드에서 포트 객체(courseStore.findById 등)로 실제 호출하는 메서드를 모은다.
 *    호출 옵션에 따라 어댑터가 일부 경로만 쓰는 메서드(METHOD_VARIANTS)는 그 경로의 메서드로 바꿔 따라간다.
 * 3. 어댑터의 각 메서드가 만드는 SDK Command(this.#private 호출을 따라감)와 IndexName을 읽는다.
 * 4. Command → IAM 작업, 포트 → 자원(테이블·GSI·버킷·User Pool)으로 바꾼다.
 *    #57: TransactWriteCommand는 IAM 작업이 따로 없다. 안의 Put·Update·Delete·ConditionCheck 항목을 각각
 *    PutItem·UpdateItem·DeleteItem·ConditionCheckItem으로 본다. Command의 TableName이 this.<속성>이면
 *    PORT_RESOURCES의 tableProps로 테이블을 고른다(없으면 table).
 * 5. 조립 지점이 읽는 TABLES.<X>와 env.<X>로 필요한 환경 변수를 정한다.
 *
 * 코드로 정할 수 없는 것(포트가 쓰는 테이블, GSI 이름 후보)만 PORT_RESOURCES에 적고,
 * 그 값도 조립 코드(tableName: TABLES.X)·어댑터 문자열·테이블 정의와 맞는지 테스트가 확인한다.
 */
const fs = require('fs');
const path = require('path');
const ts = require('typescript');
const { ROOT, ASSEMBLY, makeContext } = require('../architecture/dependency-rules');

const LAYER_ADAPTERS = 'layers/data-access/nodejs/adapters/';

/** 포트 → 자원. table은 sst.config.ts outputs.tables 키(safetyCache는 SST가 만드는 캐시 테이블). */
const PORT_RESOURCES = {
  CourseStore: { table: 'courseData' },
  UserCourseStore: {
    table: 'userCourse',
    indexes: ['usercourse_saved_at_index', 'usercourse_updated_at_index'],
  },
  // #57: WALK#·STATS는 USER_COURSE, STATS가 없을 때 읽는 옛 누적값은 USER_TABLE(legacyTableName).
  WalkLog: { table: 'userCourse', tableProps: { legacyTableName: 'user' } },
  UserLocationStore: { table: 'user' },
  UserProfileStore: { table: 'user', indexes: ['EmailIndex'] },
  AuthTokenStore: { table: 'authData' },
  SafetyCache: { table: 'safetyCache' },
  GpxStore: { bucket: true },
  IdentityProvider: { userPool: true },
};

/** src/config/dynamodb의 TABLES 키 → outputs.tables 키 */
const TABLES_KEY = {
  COURSE_DATA: 'courseData',
  USER: 'user',
  USER_COURSE: 'userCourse',
  AUTH_DATA: 'authData',
};

/** 포트 객체를 코드에서 부르는 이름(기본은 첫 글자 소문자). */
const PORT_OBJECTS = { SafetyCache: ['safetyCache', 'cache'] };
const objectsOf = (port) => PORT_OBJECTS[port] ?? [port[0].toLowerCase() + port.slice(1)];

/**
 * 호출 옵션에 따라 어댑터 안에서 일부 경로만 실행하는 메서드. 포트 → 메서드 → { 옵션 이름, 값, 따라갈 어댑터 메서드 }.
 * 모든 호출 지점이 첫 인자 객체 리터럴에 그 옵션을 정적으로 같은 값으로 넘길 때만 그 경로로 유도한다.
 * 옵션을 빼거나 값이 다르거나 정적으로 정할 수 없으면(전개, 변수) 메서드 전체 경로로 본다.
 * #55 · D13: recordRecent({ ..., returnRecord: false })는 조건부 UpdateItem(#updateRecent)만 쓴다(GetItem 없음).
 */
const METHOD_VARIANTS = {
  UserCourseStore: {
    recordRecent: { option: 'returnRecord', value: false, method: '#updateRecent' },
  },
};

const DYNAMO_ACTIONS = {
  GetCommand: 'GetItem',
  PutCommand: 'PutItem',
  UpdateCommand: 'UpdateItem',
  DeleteCommand: 'DeleteItem',
  QueryCommand: 'Query',
  ScanCommand: 'Scan',
  BatchGetCommand: 'BatchGetItem',
  BatchWriteCommand: 'BatchWriteItem',
};
/** TransactWriteItems 항목 종류 → 같은 권한을 쓰는 Command(#57). */
const TRANSACT_ITEMS = {
  Put: 'PutCommand',
  Update: 'UpdateCommand',
  Delete: 'DeleteCommand',
  ConditionCheck: 'ConditionCheckCommand',
};
DYNAMO_ACTIONS.ConditionCheckCommand = 'ConditionCheckItem';
/** 앱 클라이언트 ID나 사용자 토큰으로 호출하는 공개 Cognito API. IAM 권한이 필요 없다. */
const COGNITO_PUBLIC = new Set([
  'SignUpCommand',
  'ConfirmSignUpCommand',
  'InitiateAuthCommand',
  'GlobalSignOutCommand',
  'ForgotPasswordCommand',
  'ConfirmForgotPasswordCommand',
  'ChangePasswordCommand',
  'GetUserCommand', // #58: 프로필 보정 경로가 사용자 access token으로 신원을 읽는다
  'RespondToAuthChallengeCommand',
]);

/** 실행 환경이 넣는 변수. sst.config.ts가 선언하지 않는다. */
const RUNTIME_ENV = /^AWS_/;

const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');
const parse = (file) =>
  ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);

function listJs(dir) {
  const abs = path.join(ROOT, dir);
  return fs.readdirSync(abs, { withFileTypes: true }).flatMap((e) => {
    const child = `${dir}/${e.name}`;
    return e.isDirectory() ? listJs(child) : /\.js$/.test(e.name) ? [child] : [];
  });
}

/**
 * 어댑터 파일의 메서드별 SDK Command. { methods: { name: [{ command, indexes, tableProp }] }, literals }
 * indexes: IndexName이 없으면 null, 정적으로 정해지면 [이름], 정할 수 없으면 'dynamic'.
 * tableProp: TableName이 this.<속성>이면 그 속성 이름, 아니면 null.
 * TransactWriteCommand는 TransactItems의 항목마다 하나씩 펼친다(#57).
 */
function analyzeAdapter(file) {
  const sf = parse(file);
  const consts = {};
  const literals = new Set();
  const own = {};

  const indexesOf = (newExpr) => {
    const arg = newExpr.arguments?.[0];
    if (!arg || !ts.isObjectLiteralExpression(arg)) return null;
    const prop = arg.properties.find(
      (p) => ts.isPropertyAssignment(p) && p.name.getText(sf) === 'IndexName',
    );
    if (!prop) return null;
    const init = prop.initializer;
    if (ts.isStringLiteral(init)) return [init.text];
    if (ts.isIdentifier(init) && consts[init.text]) return [consts[init.text]];
    return 'dynamic';
  };

  const propOf = (objectLiteral, name) =>
    objectLiteral.properties.find((p) => ts.isPropertyAssignment(p) && p.name.getText(sf) === name)
      ?.initializer;
  const tablePropOf = (objectLiteral) => {
    const init = propOf(objectLiteral, 'TableName');
    return init &&
      ts.isPropertyAccessExpression(init) &&
      init.expression.kind === ts.SyntaxKind.ThisKeyword
      ? init.name.text
      : null;
  };
  const commandsOf = (newExpr) => {
    const name = newExpr.expression.text;
    const arg = newExpr.arguments?.[0];
    const literal = arg && ts.isObjectLiteralExpression(arg) ? arg : null;
    if (name !== 'TransactWriteCommand') {
      return [
        { command: name, indexes: indexesOf(newExpr), tableProp: literal && tablePropOf(literal) },
      ];
    }
    const items = literal && propOf(literal, 'TransactItems');
    if (!items || !ts.isArrayLiteralExpression(items))
      throw new Error(`${file}: TransactItems를 정적으로 읽을 수 없다`);
    return items.elements.map((element) => {
      const entry =
        ts.isObjectLiteralExpression(element) && element.properties.length === 1
          ? element.properties[0]
          : null;
      const kind = entry && ts.isPropertyAssignment(entry) ? entry.name.getText(sf) : null;
      if (!TRANSACT_ITEMS[kind] || !ts.isObjectLiteralExpression(entry.initializer))
        throw new Error(`${file}: 해석하지 못하는 트랜잭션 항목 ${kind}`);
      return {
        command: TRANSACT_ITEMS[kind],
        indexes: null,
        tableProp: tablePropOf(entry.initializer),
      };
    });
  };

  const visit = (node, method) => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))
      literals.add(node.text);
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer &&
      ts.isStringLiteral(node.initializer)
    )
      consts[node.name.text] = node.initializer.text;
    if (ts.isMethodDeclaration(node) && ts.isClassLike(node.parent)) {
      const name = node.name.getText(sf);
      own[name] = { commands: [], calls: [] };
      ts.forEachChild(node, (child) => visit(child, own[name]));
      return;
    }
    if (method) {
      if (
        ts.isNewExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text.endsWith('Command')
      )
        method.commands.push(...commandsOf(node));
      if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.expression.kind === ts.SyntaxKind.ThisKeyword
      )
        method.calls.push(node.expression.name.getText(sf));
    }
    ts.forEachChild(node, (child) => visit(child, method));
  };
  // 상수를 먼저 모은 뒤 메서드를 읽는다(파일 아래쪽 클래스가 위쪽 상수를 쓴다).
  visit(sf, null);

  const resolve = (name, seen = new Set()) => {
    if (!own[name] || seen.has(name)) return [];
    seen.add(name);
    return [...own[name].commands, ...own[name].calls.flatMap((c) => resolve(c, seen))];
  };
  const methods = Object.fromEntries(Object.keys(own).map((name) => [name, resolve(name)]));
  return { methods, literals };
}

/** 포트 이름: Layer 어댑터는 접두어를 뺀 파일 이름, 서비스 로컬 어댑터도 같다(CognitoIdentityProvider). */
const portOfAdapter = (file) => path.basename(file, '.js').replace(/^(Dynamo|S3|Cognito)/, '');
const sdkOf = (file) =>
  file.includes('/dynamo/')
    ? 'dynamodb'
    : file.includes('/s3/')
      ? 's3'
      : file.includes('/cognito/')
        ? 'cognito-idp'
        : null;

/** 서비스의 조립 지점 파일들 */
const assemblyFilesOf = (svc) =>
  Object.keys(ASSEMBLY).filter((file) => file.startsWith(`services/${svc}/`));

/** 조립 지점이 직접 import하는 AWS SDK 어댑터(메모리·HTTP 어댑터 제외) */
function awsAdaptersOf(svc) {
  const ctx = makeContext();
  const files = new Set();
  for (const file of assemblyFilesOf(svc))
    for (const spec of ctx.scan(file).specs) {
      const dep = ctx.resolve(file, spec);
      const isAdapter =
        dep.startsWith(LAYER_ADAPTERS) || dep.startsWith(`services/${svc}/adapters/`);
      if (isAdapter && sdkOf(dep)) files.add(dep);
    }
  return [...files].sort();
}

/** 서비스 코드 전체에서 포트 객체로 부르는 메서드 */
function usedMethodsOf(svc, port) {
  const ctx = makeContext();
  const names = objectsOf(port);
  const used = new Set();
  for (const file of listJs(`services/${svc}`))
    for (const { object, member } of ctx.scan(file).members)
      if (names.includes(object) && member) used.add(member);
  return [...used].sort();
}

/** 첫 인자 객체 리터럴의 option 값. 정적으로 정할 수 없거나 없으면 undefined. */
function staticOptionOf(call, option) {
  const arg = call.arguments[0];
  if (!arg || !ts.isObjectLiteralExpression(arg)) return undefined;
  if (arg.properties.some((p) => ts.isSpreadAssignment(p))) return undefined;
  const prop = arg.properties.find(
    (p) => ts.isPropertyAssignment(p) && ts.isIdentifier(p.name) && p.name.text === option,
  );
  const init = prop?.initializer;
  if (!init) return undefined;
  if (init.kind === ts.SyntaxKind.FalseKeyword) return false;
  if (init.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (ts.isStringLiteral(init) || ts.isNumericLiteral(init)) return init.text;
  return undefined;
}

/**
 * 권한을 유도할 때 따라갈 어댑터 메서드. usedMethodsOf와 같되, METHOD_VARIANTS의 메서드는
 * 모든 접근이 옵션을 정적으로 넘기는 호출일 때만 그 경로 메서드(예: #updateRecent)로 바꾼다.
 */
function effectiveMethodsOf(svc, port) {
  const names = objectsOf(port);
  const variants = METHOD_VARIANTS[port] ?? {};
  const used = new Set(usedMethodsOf(svc, port));
  for (const [method, { option, value, method: narrowed }] of Object.entries(variants)) {
    if (!used.has(method)) continue;
    let accesses = 0;
    let matching = 0;
    for (const file of listJs(`services/${svc}`)) {
      const visit = (node) => {
        if (
          ts.isPropertyAccessExpression(node) &&
          ts.isIdentifier(node.expression) &&
          names.includes(node.expression.text) &&
          node.name.text === method
        ) {
          accesses += 1;
          const call = node.parent;
          if (
            ts.isCallExpression(call) &&
            call.expression === node &&
            staticOptionOf(call, option) === value
          )
            matching += 1;
        }
        ts.forEachChild(node, visit);
      };
      visit(parse(file));
    }
    if (accesses > 0 && accesses === matching) {
      used.delete(method);
      used.add(narrowed);
    }
  }
  return [...used].sort();
}

/** 조립 코드의 new <Adapter>({ tableName: TABLES.X }) → { Adapter: outputs.tables 키 } */
function wiredTablesOf(svc) {
  return Object.fromEntries(
    Object.entries(wiredTablePropsOf(svc))
      .filter(([, props]) => props.tableName)
      .map(([adapter, props]) => [adapter, props.tableName]),
  );
}

/**
 * 조립 코드의 new <Adapter>({ <속성>: TABLES.X, ... }) → { Adapter: { 속성: outputs.tables 키 } } (#57)
 * tableName 외에 legacyTableName처럼 테이블을 받는 속성도 모은다.
 */
function wiredTablePropsOf(svc) {
  const wired = {};
  for (const file of assemblyFilesOf(svc)) {
    const sf = parse(file);
    const visit = (node) => {
      if (ts.isNewExpression(node) && ts.isIdentifier(node.expression)) {
        const arg = node.arguments?.[0];
        if (arg && ts.isObjectLiteralExpression(arg)) {
          for (const p of arg.properties) {
            const init = ts.isPropertyAssignment(p) ? p.initializer : null;
            if (
              init &&
              ts.isPropertyAccessExpression(init) &&
              init.expression.getText(sf) === 'TABLES'
            ) {
              wired[node.expression.text] ??= {};
              wired[node.expression.text][p.name.getText(sf)] =
                TABLES_KEY[init.name.text] ?? `?${init.name.text}`;
            }
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return wired;
}

/** 조립 지점이 읽는 환경 변수: TABLES.X → X_TABLE_NAME, env.X / process.env.X → X */
function requiredEnvOf(svc) {
  const ctx = makeContext();
  const env = new Set();
  for (const file of assemblyFilesOf(svc))
    for (const { object, member } of ctx.scan(file).members) {
      if (!member) continue;
      if (object === 'TABLES') env.add(`${member}_TABLE_NAME`);
      else if (object === 'env' && !RUNTIME_ENV.test(member)) env.add(member);
    }
  return [...env].sort();
}

/**
 * 서비스에 필요한 IAM 권한을 "작업 자원" 문자열 목록으로 돌려준다.
 * arns: { table(key) → ARN, bucket → 버킷 ARN, userPool → User Pool ARN }
 */
function requiredGrantsOf(svc, arns) {
  const grants = new Set();
  const details = [];
  for (const file of awsAdaptersOf(svc)) {
    const port = portOfAdapter(file);
    const res = PORT_RESOURCES[port];
    if (!res) throw new Error(`${file}: PORT_RESOURCES에 ${port}가 없다`);
    const { methods } = analyzeAdapter(file);
    const used = effectiveMethodsOf(svc, port);
    for (const method of used) {
      if (!methods[method]) throw new Error(`${svc}: ${port}.${method}가 ${file}에 없다`);
      for (const { command, indexes, tableProp } of methods[method]) {
        const sdk = sdkOf(file);
        let action;
        let resources;
        if (sdk === 'dynamodb') {
          if (!DYNAMO_ACTIONS[command]) throw new Error(`${file}: 모르는 Command ${command}`);
          action = `dynamodb:${DYNAMO_ACTIONS[command]}`;
          const tableKey =
            tableProp && tableProp !== 'tableName' ? res.tableProps?.[tableProp] : res.table;
          if (!tableKey)
            throw new Error(`${file}: PORT_RESOURCES.${port}.tableProps에 ${tableProp}가 없다`);
          const table = arns.table(tableKey);
          const names = indexes === 'dynamic' ? res.indexes : indexes;
          resources = names ? names.map((n) => `${table}/index/${n}`) : [table];
        } else if (sdk === 's3') {
          if (command !== 'GetObjectCommand') throw new Error(`${file}: 모르는 Command ${command}`);
          action = 's3:GetObject';
          resources = [`${arns.bucket}/*`];
        } else {
          if (COGNITO_PUBLIC.has(command)) continue;
          if (!/^Admin[A-Za-z]+Command$/.test(command))
            throw new Error(`${file}: 모르는 Command ${command}`);
          action = `cognito-idp:${command.replace(/Command$/, '')}`;
          resources = [arns.userPool];
        }
        for (const r of resources) {
          grants.add(`${action} ${r}`);
          details.push({ port, method, action, resource: r });
        }
      }
    }
  }
  return { grants: [...grants].sort(), details };
}

/** sst.config.ts 함수 선언의 권한을 "작업 자원" 목록으로 펼친다. */
const declaredGrantsOf = (fn) =>
  [
    ...new Set(
      fn.permissions.flatMap(({ actions, resources }) =>
        actions.flatMap((a) => resources.map((r) => `${a} ${r}`)),
      ),
    ),
  ].sort();

/** 선언과 유도 결과의 차이: extra(잉여 권한), missing(누락 권한) */
const diff = (declared, required) => ({
  extra: declared.filter((g) => !required.includes(g)),
  missing: required.filter((g) => !declared.includes(g)),
});

module.exports = {
  PORT_RESOURCES,
  METHOD_VARIANTS,
  analyzeAdapter,
  awsAdaptersOf,
  usedMethodsOf,
  effectiveMethodsOf,
  wiredTablesOf,
  wiredTablePropsOf,
  requiredEnvOf,
  requiredGrantsOf,
  declaredGrantsOf,
  diff,
  portOfAdapter,
  assemblyFilesOf,
};
