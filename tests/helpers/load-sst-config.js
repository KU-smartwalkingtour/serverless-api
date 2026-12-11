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

async function loadSstConfig({ stage = 'dev' } = {}) {
  const source = fs.readFileSync(CONFIG_PATH, 'utf8');
  const { code } = esbuild.transformSync(source, { loader: 'ts', format: 'cjs' });

  const functions = {};
  const routes = [];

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
    process: { env: {} },
    $config: (cfg) => cfg,
    $interpolate: (strings, ...values) =>
      strings.reduce((acc, s, i) => acc + s + (i < values.length ? values[i] : ''), ''),
    $app: { stage },
    sst,
    aws: { cloudwatch: { MetricAlarm: class {} } },
  };
  sandbox.exports = sandbox.module.exports;
  vm.runInNewContext(code, sandbox, { filename: CONFIG_PATH });

  const config = sandbox.module.exports.default;
  const outputs = await config.run();
  return { config, functions, routes, outputs };
}

module.exports = { loadSstConfig };
