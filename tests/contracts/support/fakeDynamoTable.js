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
 */
const { ConditionalCheckFailedException } = require('@aws-sdk/client-dynamodb');
const {
  DeleteCommand,
  GetCommand,
  PutCommand,
  QueryCommand,
  UpdateCommand,
} = require('@aws-sdk/lib-dynamodb');
const { mockClient } = require('aws-sdk-client-mock');

const clone = (value) => (value === undefined ? undefined : structuredClone(value));

const conditionFailed = () =>
  new ConditionalCheckFailedException({ message: 'The conditional request failed', $metadata: {} });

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

/**
 * @param {object} options
 * @param {object} options.client  DynamoDBDocumentClient 인스턴스(이 인스턴스만 가로챈다)
 * @param {string} options.tableName
 * @param {{hashKey:string, rangeKey:string}} options.primaryIndex
 * @param {Record<string,{hashKey:string, rangeKey:string}>} [options.globalIndexes]
 * @param {boolean} [options.lagIndexes]
 * @param {number} [options.pageSize]
 */
function createFakeTable({
  client,
  tableName,
  primaryIndex,
  globalIndexes = {},
  lagIndexes = false,
  pageSize,
}) {
  const mock = mockClient(client);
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

  const checkTable = (input) => {
    if (input.TableName !== tableName) throw new Error(`알 수 없는 테이블: ${input.TableName}`);
  };

  mock.onAnyCommand().rejects(new Error('가짜 테이블이 지원하지 않는 명령'));

  mock.on(GetCommand).callsFake(async (input) => {
    checkTable(input);
    await Promise.resolve();
    const item = items.get(keyOf(input.Key));
    return item ? { Item: clone(item) } : {};
  });

  mock.on(PutCommand).callsFake(async (input) => {
    checkTable(input);
    await Promise.resolve();
    const id = keyOf(input.Item);
    if (!evaluate(input.ConditionExpression, items.get(id), input.ExpressionAttributeValues)) {
      throw conditionFailed();
    }
    const old = items.get(id);
    items.set(id, clone(input.Item));
    commit();
    return input.ReturnValues === 'ALL_OLD' && old ? { Attributes: clone(old) } : {};
  });

  mock.on(DeleteCommand).callsFake(async (input) => {
    checkTable(input);
    await Promise.resolve();
    const id = keyOf(input.Key);
    const old = items.get(id);
    if (!evaluate(input.ConditionExpression, old, input.ExpressionAttributeValues)) {
      throw conditionFailed();
    }
    items.delete(id);
    commit();
    return input.ReturnValues === 'ALL_OLD' && old ? { Attributes: clone(old) } : {};
  });

  mock.on(UpdateCommand).callsFake(async (input) => {
    checkTable(input);
    await Promise.resolve();
    const id = keyOf(input.Key);
    const old = items.get(id);
    const values = input.ExpressionAttributeValues;
    if (!evaluate(input.ConditionExpression, old, values)) throw conditionFailed();
    const next = applyUpdate(input.UpdateExpression, old ?? { ...input.Key }, values);
    items.set(id, next);
    commit();
    if (input.ReturnValues === 'ALL_OLD') return old ? { Attributes: clone(old) } : {};
    if (input.ReturnValues === 'ALL_NEW') return { Attributes: clone(next) };
    if (input.ReturnValues === 'UPDATED_NEW') {
      const changed = Object.keys(next).filter((name) => next[name] !== old?.[name]);
      return { Attributes: Object.fromEntries(changed.map((name) => [name, clone(next[name])])) };
    }
    if (input.ReturnValues && input.ReturnValues !== 'NONE') {
      throw new Error(`가짜 테이블이 지원하지 않는 ReturnValues: ${input.ReturnValues}`);
    }
    return {};
  });

  mock.on(QueryCommand).callsFake(async (input) => {
    checkTable(input);
    await Promise.resolve();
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
  });

  return {
    mock,
    items: () => [...items.values()].map(clone),
    put: (item) => {
      items.set(keyOf(item), clone(item));
      commit();
    },
    settleIndexes: async () => {
      indexView = new Map(items);
    },
    restore: () => mock.restore(),
  };
}

module.exports = { createFakeTable, evaluate };
