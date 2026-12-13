/**
 * aws-sdk-client-mock 위에서 DynamoDB 테이블 하나를 흉내 내는 계약 하네스용 가짜 테이블 (#46).
 *
 * 목적은 어댑터가 보내는 조건식·갱신식·GSI 질의를 문자열 비교가 아니라 실제로 평가하는 것이다.
 * 지원하는 문법만 해석하고, 모르는 식은 예외로 실패시켜 검사가 조용히 통과하지 않게 한다.
 *
 * - 조건식: attribute_exists(a), attribute_not_exists(a), begins_with(a, :v), a = :v, a < :v, a > :v,
 *           a <= :v, a >= :v, AND / OR (괄호 없음, AND가 OR보다 먼저 묶인다)
 *           크기 비교는 DynamoDB처럼 타입이 다르면 거짓이다(#49).
 * - 갱신식: SET a = :v, b = if_not_exists(b, :v), c = if_not_exists(c, :z) + :v (#49: 숫자만 더한다)
 * - Get(ConsistentRead 포함, #49), Put, Delete, Update(ReturnValues NONE|ALL_OLD|ALL_NEW|UPDATED_NEW),
 *   Query(기본 키·GSI, Limit, Select COUNT, ExclusiveStartKey, ScanIndexForward)
 * - 명령마다 원자적으로 적용한다(DynamoDB의 항목 단위 원자성). 동시 요청은 Promise.all로 겹쳐 보낸다.
 * - GSI는 정렬 키 속성이 있는 항목만 담는다(희소 인덱스). lagIndexes면 settleIndexes() 전까지 이전 상태를 읽는다.
 * - pageSize는 1MB 페이지 한도를 흉내 낸다. 그 수만큼 평가하면 LastEvaluatedKey를 준다.
 * - #57: 클라이언트 하나에 테이블 여러 개(createFakeTables)와 TransactWriteCommand(Put·Update·Delete·
 *   ConditionCheck)를 지원한다. 모든 조건을 같은 상태에서 평가해 하나라도 실패하면 아무것도 쓰지 않고
 *   TransactionCanceledException(CancellationReasons: 항목마다 'ConditionalCheckFailed' 또는 'None')을 던진다.
 *   failNextTransaction(error)는 다음 트랜잭션 한 번을 그 오류로 실패시킨다(쓰기 없음).
 * - #59: BatchWriteCommand(DeleteRequest·PutRequest, 조건 없음). 요청마다 따로 적용한다.
 *   leaveUnprocessed(count)는 다음 배치 한 번에서 마지막 count개를 적용하지 않고 UnprocessedItems로 돌려준다.
 * - #65: BatchGetCommand(Keys만, 미처리 키 없음). failNext(kind, tableName, error)는 그 테이블의 다음
 *   kind 명령(Get·Put·Delete·Update·Query·BatchWrite·BatchGet) 한 번을 쓰기 없이 그 오류로 실패시킨다.
 */
const {
  ConditionalCheckFailedException,
  TransactionCanceledException,
} = require('@aws-sdk/client-dynamodb');
const {
  BatchGetCommand,
  BatchWriteCommand,
  DeleteCommand,
  GetCommand,
  PutCommand,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
} = require('@aws-sdk/lib-dynamodb');
const { mockClient } = require('aws-sdk-client-mock');

const clone = (value) => (value === undefined ? undefined : structuredClone(value));

const conditionFailed = () =>
  new ConditionalCheckFailedException({ message: 'The conditional request failed', $metadata: {} });

const transactionCanceled = (codes) =>
  new TransactionCanceledException({
    message: `Transaction cancelled, please refer cancellation reasons for specific reasons [${codes.join(', ')}]`,
    CancellationReasons: codes.map((Code) => ({ Code })),
    $metadata: {},
  });

function evaluate(expression, item, values = {}) {
  if (!expression) return true;
  return expression
    .split(/\s+OR\s+/)
    .some((clause) =>
      clause.split(/\s+AND\s+/).every((term) => evaluateTerm(term.trim(), item, values)),
    );
}

function evaluateTerm(term, item, values) {
  const value = (name) => {
    if (!Object.hasOwn(values, name)) throw new Error(`값 ${name}가 없다: ${term}`);
    return values[name];
  };
  let match;
  if ((match = term.match(/^attribute_exists\((\w+)\)$/))) return item?.[match[1]] !== undefined;
  if ((match = term.match(/^attribute_not_exists\((\w+)\)$/)))
    return item?.[match[1]] === undefined;
  if ((match = term.match(/^begins_with\((\w+),\s*(:\w+)\)$/))) {
    const actual = item?.[match[1]];
    return typeof actual === 'string' && actual.startsWith(value(match[2]));
  }
  if ((match = term.match(/^(\w+)\s*(<=|>=|=|<|>)\s*(:\w+)$/))) {
    const actual = item?.[match[1]];
    if (actual === undefined) return false;
    const expected = value(match[3]);
    if (match[2] === '=') return actual === expected;
    if (actual === null || typeof actual !== typeof expected) return false;
    if (match[2] === '<') return actual < expected;
    if (match[2] === '>') return actual > expected;
    return match[2] === '<=' ? actual <= expected : actual >= expected;
  }
  throw new Error(`가짜 테이블이 해석하지 못하는 식: ${term}`);
}

function applyUpdate(expression, item, values) {
  const match = expression.match(/^SET\s+(.+)$/i);
  if (!match) throw new Error(`가짜 테이블이 해석하지 못하는 갱신식: ${expression}`);
  const next = { ...item };
  for (const assignment of match[1].split(/,\s*(?![^()]*\))/)) {
    let parts;
    if ((parts = assignment.trim().match(/^(\w+)\s*=\s*(:\w+)$/))) {
      next[parts[1]] = values[parts[2]];
    } else if (
      (parts = assignment.trim().match(/^(\w+)\s*=\s*if_not_exists\((\w+),\s*(:\w+)\)$/))
    ) {
      next[parts[1]] = item[parts[2]] !== undefined ? item[parts[2]] : values[parts[3]];
    } else if (
      (parts = assignment
        .trim()
        .match(/^(\w+)\s*=\s*if_not_exists\((\w+),\s*(:\w+)\)\s*\+\s*(:\w+)$/))
    ) {
      const base = item[parts[2]] !== undefined ? item[parts[2]] : values[parts[3]];
      const addend = values[parts[4]];
      if (typeof base !== 'number' || typeof addend !== 'number') {
        throw Object.assign(new Error('An operand in the update expression has an incorrect data type'), {
          name: 'ValidationException',
        });
      }
      next[parts[1]] = base + addend;
    } else {
      throw new Error(`가짜 테이블이 해석하지 못하는 갱신식: ${assignment}`);
    }
  }
  return next;
}

/** 테이블 하나의 상태와 명령 처리. 조건 평가(check)와 반영(apply)을 나눠 트랜잭션에서도 쓴다. */
function makeTableState({ primaryIndex, globalIndexes = {}, lagIndexes = false, pageSize }) {
  const items = new Map();
  let indexView = new Map();
  const keyOf = (key) => JSON.stringify([key[primaryIndex.hashKey], key[primaryIndex.rangeKey]]);
  const keyFrom = (item) => ({
    [primaryIndex.hashKey]: item[primaryIndex.hashKey],
    [primaryIndex.rangeKey]: item[primaryIndex.rangeKey],
  });
  const commit = () => {
    if (!lagIndexes) indexView = new Map(items);
  };

  /** 쓰기 명령 하나: check()는 조건만 평가하고, apply()는 반영한 뒤 응답을 돌려준다. */
  const write = {
    Put: (input) => {
      const id = keyOf(input.Item);
      return {
        check: () => evaluate(input.ConditionExpression, items.get(id), input.ExpressionAttributeValues),
        apply: () => {
          const old = items.get(id);
          items.set(id, clone(input.Item));
          return input.ReturnValues === 'ALL_OLD' && old ? { Attributes: clone(old) } : {};
        },
      };
    },
    Delete: (input) => {
      const id = keyOf(input.Key);
      return {
        check: () => evaluate(input.ConditionExpression, items.get(id), input.ExpressionAttributeValues),
        apply: () => {
          const old = items.get(id);
          items.delete(id);
          return input.ReturnValues === 'ALL_OLD' && old ? { Attributes: clone(old) } : {};
        },
      };
    },
    Update: (input) => {
      const id = keyOf(input.Key);
      const values = input.ExpressionAttributeValues;
      return {
        check: () => evaluate(input.ConditionExpression, items.get(id), values),
        apply: () => {
          const old = items.get(id);
          const next = applyUpdate(input.UpdateExpression, old ?? { ...input.Key }, values);
          items.set(id, next);
          if (input.ReturnValues === 'ALL_OLD') return old ? { Attributes: clone(old) } : {};
          if (input.ReturnValues === 'ALL_NEW') return { Attributes: clone(next) };
          if (input.ReturnValues === 'UPDATED_NEW') {
            const changed = Object.keys(next).filter((name) => next[name] !== old?.[name]);
            return {
              Attributes: Object.fromEntries(changed.map((name) => [name, clone(next[name])])),
            };
          }
          if (input.ReturnValues && input.ReturnValues !== 'NONE') {
            throw new Error(`가짜 테이블이 지원하지 않는 ReturnValues: ${input.ReturnValues}`);
          }
          return {};
        },
      };
    },
    ConditionCheck: (input) => {
      const id = keyOf(input.Key);
      return {
        check: () => evaluate(input.ConditionExpression, items.get(id), input.ExpressionAttributeValues),
        apply: () => ({}),
      };
    },
  };

  const get = (input) => {
    const item = items.get(keyOf(input.Key));
    return item ? { Item: clone(item) } : {};
  };

  const query = (input) => {
    const index = input.IndexName ? globalIndexes[input.IndexName] : primaryIndex;
    if (!index) throw new Error(`알 수 없는 인덱스: ${input.IndexName}`);
    const source = input.IndexName ? indexView : items;
    const values = input.ExpressionAttributeValues ?? {};
    const direction = input.ScanIndexForward === false ? -1 : 1;
    const orderKey = (item) => [item[index.rangeKey], item[primaryIndex.rangeKey]];
    const compare = (a, b) => {
      const [ra, ta] = orderKey(a);
      const [rb, tb] = orderKey(b);
      if (ra !== rb) return (ra < rb ? -1 : 1) * direction;
      return ta === tb ? 0 : (ta < tb ? -1 : 1) * direction;
    };
    // KeyConditionExpression은 해시 키와(선택) 정렬 키 조건이다.
    const candidates = [...source.values()]
      .filter((item) => item[index.rangeKey] !== undefined)
      .filter((item) => evaluate(input.KeyConditionExpression, item, values))
      .sort(compare);
    let start = 0;
    if (input.ExclusiveStartKey) {
      const after = input.ExclusiveStartKey;
      start = candidates.findIndex((item) => compare(item, after) > 0);
      if (start === -1) start = candidates.length;
    }
    const limit = Math.min(input.Limit ?? Infinity, pageSize ?? Infinity);
    const evaluated = candidates.slice(start, start + limit);
    const matched = evaluated.filter((item) => evaluate(input.FilterExpression, item, values));
    const result = { Count: matched.length, ScannedCount: evaluated.length };
    if (input.Select !== 'COUNT') result.Items = matched.map(clone);
    // DynamoDB처럼 한도만큼 평가했으면 뒤에 항목이 없어도 LastEvaluatedKey를 줄 수 있다.
    if (evaluated.length === limit && limit !== Infinity) {
      const last = evaluated[evaluated.length - 1];
      result.LastEvaluatedKey = {
        ...keyFrom(last),
        ...(input.IndexName && { [index.rangeKey]: last[index.rangeKey] }),
      };
    }
    return result;
  };

  return {
    write,
    get,
    query,
    commit,
    view: {
      items: () => [...items.values()].map(clone),
      put: (item) => {
        items.set(keyOf(item), clone(item));
        commit();
      },
      settleIndexes: async () => {
        indexView = new Map(items);
      },
    },
  };
}

/**
 * 클라이언트 하나에 테이블 여러 개를 붙인다(#57: WalkLog는 USER_COURSE와 USER_TABLE을 함께 쓴다).
 * @param {object} options
 * @param {object} options.client  DynamoDBDocumentClient 인스턴스(이 인스턴스만 가로챈다)
 * @param {Record<string, {primaryIndex:{hashKey:string, rangeKey:string},
 *   globalIndexes?:Record<string,{hashKey:string, rangeKey:string}>, lagIndexes?:boolean, pageSize?:number}>} options.tables
 *   테이블 이름 → 정의
 * @returns {{ mock, table:(name:string)=>{items, put, settleIndexes}, failNextTransaction:(error:Error)=>void, restore }}
 */
function createFakeTables({ client, tables }) {
  const mock = mockClient(client);
  const states = new Map(Object.entries(tables).map(([name, def]) => [name, makeTableState(def)]));
  const pendingTransactionFailures = [];
  const pendingUnprocessed = [];
  const pendingFailures = [];

  /** failNext로 예약한 실패가 이 명령에 해당하면 꺼내서 던진다. */
  const injectFailure = (kind, tableNames) => {
    const index = pendingFailures.findIndex(
      (f) => f.kind === kind && tableNames.includes(f.tableName),
    );
    if (index !== -1) throw pendingFailures.splice(index, 1)[0].error;
  };

  const stateOf = (input) => {
    const state = states.get(input.TableName);
    if (!state) throw new Error(`알 수 없는 테이블: ${input.TableName}`);
    return state;
  };
  const single = (kind) => async (input) => {
    const state = stateOf(input);
    await Promise.resolve();
    injectFailure(kind, [input.TableName]);
    const op = state.write[kind](input);
    if (!op.check()) throw conditionFailed();
    const result = op.apply();
    state.commit();
    return result;
  };

  mock.onAnyCommand().rejects(new Error('가짜 테이블이 지원하지 않는 명령'));

  mock.on(GetCommand).callsFake(async (input) => {
    const state = stateOf(input);
    await Promise.resolve();
    injectFailure('Get', [input.TableName]);
    return state.get(input);
  });
  mock.on(PutCommand).callsFake(single('Put'));
  mock.on(DeleteCommand).callsFake(single('Delete'));
  mock.on(UpdateCommand).callsFake(single('Update'));
  mock.on(QueryCommand).callsFake(async (input) => {
    const state = stateOf(input);
    await Promise.resolve();
    injectFailure('Query', [input.TableName]);
    return state.query(input);
  });

  mock.on(BatchGetCommand).callsFake(async (input) => {
    await Promise.resolve();
    injectFailure('BatchGet', Object.keys(input.RequestItems));
    const Responses = {};
    for (const [TableName, { Keys }] of Object.entries(input.RequestItems)) {
      if (Keys.length > 100) throw new Error('BatchGetItem은 키 100개까지다');
      const state = stateOf({ TableName });
      Responses[TableName] = Keys.map((Key) => state.get({ Key }).Item).filter(Boolean);
    }
    return { Responses, UnprocessedKeys: {} };
  });

  mock.on(TransactWriteCommand).callsFake(async (input) => {
    const entries = input.TransactItems.map((entry) => {
      const kinds = Object.keys(entry);
      if (kinds.length !== 1 || !['Put', 'Update', 'Delete', 'ConditionCheck'].includes(kinds[0]))
        throw new Error(`가짜 테이블이 해석하지 못하는 트랜잭션 항목: ${kinds.join(',')}`);
      const body = entry[kinds[0]];
      return { state: stateOf(body), op: stateOf(body).write[kinds[0]](body) };
    });
    await Promise.resolve();
    if (pendingTransactionFailures.length > 0) throw pendingTransactionFailures.shift();
    // 모든 조건을 같은 상태에서 평가한다. 하나라도 실패하면 아무것도 쓰지 않는다.
    const codes = entries.map(({ op }) => (op.check() ? 'None' : 'ConditionalCheckFailed'));
    if (codes.includes('ConditionalCheckFailed')) throw transactionCanceled(codes);
    for (const { op } of entries) op.apply();
    for (const state of new Set(entries.map((e) => e.state))) state.commit();
    return {};
  });

  mock.on(BatchWriteCommand).callsFake(async (input) => {
    await Promise.resolve();
    injectFailure('BatchWrite', Object.keys(input.RequestItems));
    const requests = Object.entries(input.RequestItems).flatMap(([TableName, list]) => {
      if (list.length > 25) throw new Error('BatchWriteItem은 요청 25개까지다');
      return list.map((request) => ({ TableName, request }));
    });
    const skip = pendingUnprocessed.length > 0 ? pendingUnprocessed.shift() : 0;
    const applied = requests.slice(0, requests.length - skip);
    const unprocessed = requests.slice(requests.length - skip);
    for (const { TableName, request } of applied) {
      const state = stateOf({ TableName });
      if (request.DeleteRequest) state.write.Delete({ TableName, ...request.DeleteRequest }).apply();
      else if (request.PutRequest) state.write.Put({ TableName, ...request.PutRequest }).apply();
      else throw new Error(`가짜 테이블이 해석하지 못하는 배치 요청: ${Object.keys(request)}`);
      state.commit();
    }
    const UnprocessedItems = {};
    for (const { TableName, request } of unprocessed)
      (UnprocessedItems[TableName] ??= []).push(request);
    return { UnprocessedItems };
  });

  return {
    mock,
    table: (name) => {
      const state = states.get(name);
      if (!state) throw new Error(`알 수 없는 테이블: ${name}`);
      return state.view;
    },
    failNextTransaction: (error) => pendingTransactionFailures.push(error),
    leaveUnprocessed: (count) => pendingUnprocessed.push(count),
    failNext: (kind, tableName, error) => pendingFailures.push({ kind, tableName, error }),
    restore: () => mock.restore(),
  };
}

/**
 * 테이블 하나짜리 가짜 DynamoDB(#46부터 쓰던 형태).
 * @param {object} options
 * @param {object} options.client  DynamoDBDocumentClient 인스턴스(이 인스턴스만 가로챈다)
 * @param {string} options.tableName
 * @param {{hashKey:string, rangeKey:string}} options.primaryIndex
 * @param {Record<string,{hashKey:string, rangeKey:string}>} [options.globalIndexes]
 * @param {boolean} [options.lagIndexes]
 * @param {number} [options.pageSize]
 */
function createFakeTable({ client, tableName, ...definition }) {
  const db = createFakeTables({ client, tables: { [tableName]: definition } });
  return {
    mock: db.mock,
    ...db.table(tableName),
    failNextTransaction: db.failNextTransaction,
    leaveUnprocessed: db.leaveUnprocessed,
    restore: db.restore,
  };
}

module.exports = { createFakeTable, createFakeTables, evaluate };
