/**
 * sst.config.ts를 AWS·SST 없이 읽어, 선언된 Function과 Route를 돌려준다.
 *
 * - esbuild로 TypeScript를 CommonJS로 바꾸고, SST 전역($config, sst, $interpolate, $app, aws)을
 *   기록만 하는 가짜 객체로 바꿔 run()을 실행한다.
 * - 배포, sst diff, AWS 호출은 하지 않는다.
 * - files: { 절대경로: 내용 }을 주면 sst.config.ts가 node:fs로 읽는 그 파일 대신 내용을 쓴다
 *   (예: Layer 버전 고정표 layers/data-access/pins.json).
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const esbuild = require('esbuild');

const CONFIG_PATH = path.resolve(__dirname, '../../sst.config.ts');

async function loadSstConfig({ stage = 'dev', env = {}, files = {} } = {}) {
  const source = fs.readFileSync(CONFIG_PATH, 'utf8');
  // vm 샌드박스는 동적 import를 처리하지 못하므로 import()를 require()로 바꾼다.
  const { code } = esbuild.transformSync(source, {
    loader: 'ts',
    format: 'cjs',
    supported: { 'dynamic-import': false },
  });

  const functions = {};
  const layers = {};
  const apis = {};
  const userPoolClients = {};
  const userPools = {};
  const layerOptions = {};
  const routes = [];
  const tables = {};
  const buckets = {};

  class Fn {
    constructor(name, args) {
      this.name = name;
      this.args = args;
      this.arn = `fn:${name}`;
      functions[name] = args;
    }
  }

  const sst = {
    aws: {
      Function: Fn,
      Dynamo: class {
        constructor(name, args) {
          this.name = args?.transform?.table?.name || `ku-swt-${stage}-${name}`;
          this.arn = `arn:aws:dynamodb:ap-northeast-2:*:table/${this.name}`;
          tables[name] = { name: this.name, arn: this.arn, args };
        }
      },
      Bucket: class {
        constructor(name, args) {
          this.name = args?.transform?.bucket?.bucket || `ku-swt-${stage}-${name.toLowerCase()}`;
          this.arn = `arn:aws:s3:::${this.name}`;
          buckets[name] = { name: this.name, arn: this.arn, args };
        }
      },
      CognitoUserPool: class {
        constructor(name, args) {
          userPools[name] = args; // #58: 가입 확인 트리거 연결 검사
          this.id = 'user-pool-id';
          this.arn = 'arn:aws:cognito-idp:ap-northeast-2:000000000000:userpool/user-pool-id';
        }
        addClient(name, args) {
          userPoolClients[name] = args; // #59: 토큰 유효기간 검사
          return { id: 'user-pool-client-id' };
        }
      },
      ApiGatewayV2: class {
        constructor(name, args) {
          apis[name] = args; // #134: CORS 설정 검사
          this.url = 'https://api.example.com';
          this.nodes = { api: { id: 'api-id' } };
        }
        addAuthorizer() {
          return { id: 'authorizer-id' };
        }
        route(routeKey, target, options) {
          const fnName = typeof target === 'string' ? target.replace(/^fn:/, '') : null;
          routes.push({
            routeKey,
            functionName: fnName,
            handler: typeof target === 'string' ? functions[fnName].handler : target.handler,
            authorizer: options?.auth?.jwt?.authorizer,
            auth: Boolean(options && options.auth),
          });
        }
      },
      SnsTopic: class {
        constructor() {
          this.arn = 'sns-arn';
        }
      },
    },
  };

  const sandboxFs = {
    ...fs,
    readFileSync: (file, ...rest) =>
      Object.prototype.hasOwnProperty.call(files, file) ? files[file] : fs.readFileSync(file, ...rest),
  };
  const sandboxRequire = (id) => {
    if (id === 'fs' || id === 'node:fs') return sandboxFs;
    throw new Error(`sst.config.ts가 예상하지 못한 모듈을 불러온다: ${id}`);
  };

  const sandbox = {
    require: sandboxRequire,
    module: { exports: {} },
    exports: {},
    process: { env: { ...env } },
    $config: (cfg) => cfg,
    $interpolate: (strings, ...values) =>
      strings.reduce((acc, s, i) => acc + s + (i < values.length ? values[i] : ''), ''),
    $app: { stage },
    $cli: { paths: { root: path.dirname(CONFIG_PATH) } },
    sst,
    $util: {
      asset: {
        AssetArchive: class {
          constructor(assets) {
            this.assets = assets;
          }
        },
        FileArchive: class {
          constructor(path) {
            this.path = path;
          }
        },
      },
    },
    aws: {
      lambda: {
        LayerVersion: class {
          constructor(name, args, opts) {
            this.arn = 'layer:' + name;
            this.layerArn = 'layer-unversioned:' + name;
            this.version = 'version:' + name;
            layers[name] = args;
            layerOptions[name] = opts;
          }
        },
      },
      cloudwatch: { MetricAlarm: class {} },
    },
  };
  sandbox.exports = sandbox.module.exports;
  vm.runInNewContext(code, sandbox, { filename: CONFIG_PATH });

  const config = sandbox.module.exports.default;
  const outputs = await config.run();
  return {
    config,
    layers,
    layerOptions,
    functions,
    routes,
    tables,
    buckets,
    outputs,
    apis,
    userPoolClients,
    userPools,
  };
}

module.exports = { loadSstConfig };
