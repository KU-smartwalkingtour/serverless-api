/**
 * sst.config.ts를 AWS·SST 없이 읽어, 선언된 Function과 Route를 돌려준다.
 *
 * - esbuild로 TypeScript를 CommonJS로 바꾸고, SST 전역($config, sst, $interpolate, $app, aws)을
 *   기록만 하는 가짜 객체로 바꿔 run()을 실행한다.
 * - 배포, sst diff, AWS 호출은 하지 않는다.
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const esbuild = require('esbuild');

const CONFIG_PATH = path.resolve(__dirname, '../../sst.config.ts');

async function loadSstConfig({ stage = 'dev', env = {} } = {}) {
  const source = fs.readFileSync(CONFIG_PATH, 'utf8');
  const { code } = esbuild.transformSync(source, { loader: 'ts', format: 'cjs' });

  const functions = {};
  const layers = {};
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
        constructor() {
          this.id = 'user-pool-id';
        }
        addClient() {
          return { id: 'user-pool-client-id' };
        }
      },
      ApiGatewayV2: class {
        constructor() {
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

  const sandbox = {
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
          constructor(name, args) {
            this.arn = 'layer:' + name;
            layers[name] = args;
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
  return { config, layers, functions, routes, tables, buckets, outputs };
}

module.exports = { loadSstConfig };
