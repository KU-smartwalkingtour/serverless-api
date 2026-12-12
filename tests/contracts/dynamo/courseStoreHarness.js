/**
 * DynamoCourseStore 계약 하네스 (#44). AWS 없이 aws-sdk-client-mock으로 COURSE_DATA(키: course_id)를 흉내 낸다.
 *
 * 실제 DynamoDB처럼 동작하는 부분:
 *   Scan       Limit(pageSize) 단위로 자른 뒤 FilterExpression을 적용하므로 빈 페이지가 생길 수 있다.
 *              다음 페이지가 있으면 LastEvaluatedKey를 준다.
 *   GetItem    course_id 키로 한 건을 찾는다.
 *   BatchGet   키가 100개를 넘거나 중복 키가 있으면 ValidationException으로 거부한다.
 *              simulate.unprocessedKeys의 키는 지정한 횟수만큼 UnprocessedKeys로 돌려준다.
 *   쓰기 명령  모두 거부한다(코스 저장소는 읽기 전용).
 * 응답 항목은 매번 복사해 돌려준다.
 */
const { BatchGetCommand, GetCommand, ScanCommand } = require('@aws-sdk/lib-dynamodb');
const { DynamoCourseStore } = require('data-access/adapters/dynamo/DynamoCourseStore');

const TABLE_NAME = 'course-data-contract';
const FILTER = 'attribute_exists(course_id) AND attribute_not_exists(PK)';
const BATCH_GET_LIMIT = 100;

const validationError = (message) =>
  Object.assign(new Error(message), { name: 'ValidationException' });

const matchesFilter = (row) => Object.hasOwn(row, 'course_id') && !Object.hasOwn(row, 'PK');

/**
 * @param {import('aws-sdk-client-mock').AwsStub} mock DynamoDBDocumentClient에 건 mockClient
 * @param {object} client mock이 가로채는 DynamoDBDocumentClient
 */
const makeDynamoCourseStoreHarness =
  (mock, client) =>
  ({ rows = [], simulate = {} } = {}) => {
    const items = rows.map((row) => structuredClone(row));
    const byKey = new Map(
      items.filter((row) => typeof row.course_id === 'string').map((row) => [row.course_id, row]),
    );
    const pageSize = simulate.pageSize ?? Infinity;
    const unprocessed = new Map(
      (simulate.unprocessedKeys?.ids ?? []).map((id) => [id, simulate.unprocessedKeys.times]),
    );
    let scans = 0;
    let maxKeys = 0;

    const table = (input) => {
      if (input.TableName !== TABLE_NAME)
        throw validationError(`알 수 없는 테이블: ${input.TableName}`);
    };

    mock.reset();
    mock.onAnyCommand().rejects(validationError('코스 저장소는 읽기 전용이다'));

    mock.on(ScanCommand).callsFake((input) => {
      table(input);
      if (input.FilterExpression !== undefined && input.FilterExpression !== FILTER) {
        throw validationError(`하네스가 모르는 FilterExpression: ${input.FilterExpression}`);
      }
      scans += 1;
      const start = input.ExclusiveStartKey?.position ?? 0;
      const end = Math.min(start + pageSize, items.length);
      const page = items.slice(start, end);
      return {
        Items: (input.FilterExpression ? page.filter(matchesFilter) : page).map((row) =>
          structuredClone(row),
        ),
        ...(end < items.length && {
          LastEvaluatedKey: { course_id: String(items[end - 1].course_id), position: end },
        }),
      };
    });

    mock.on(GetCommand).callsFake((input) => {
      table(input);
      const id = input.Key?.course_id;
      if (typeof id !== 'string' || id === '') throw validationError('잘못된 키');
      const row = byKey.get(id);
      return row ? { Item: structuredClone(row) } : {};
    });

    mock.on(BatchGetCommand).callsFake((input) => {
      const tables = Object.keys(input.RequestItems ?? {});
      if (tables.length !== 1) throw validationError('테이블은 하나만 요청해야 한다');
      table({ TableName: tables[0] });
      const keys = input.RequestItems[TABLE_NAME].Keys;
      maxKeys = Math.max(maxKeys, keys.length);
      if (keys.length === 0 || keys.length > BATCH_GET_LIMIT) {
        throw validationError(`BatchGet 키 수 위반: ${keys.length}`);
      }
      const ids = keys.map((key) => key.course_id);
      if (new Set(ids).size !== ids.length) {
        throw validationError('Provided list of item keys contains duplicates');
      }
      const found = [];
      const pending = [];
      for (const id of ids) {
        const left = unprocessed.get(id) ?? 0;
        if (left > 0) {
          unprocessed.set(id, left - 1);
          pending.push({ course_id: id });
        } else if (byKey.has(id)) {
          found.push(structuredClone(byKey.get(id)));
        }
      }
      return {
        Responses: { [TABLE_NAME]: found },
        UnprocessedKeys: pending.length ? { [TABLE_NAME]: { Keys: pending } } : {},
      };
    });

    return {
      store: new DynamoCourseStore({ client, tableName: TABLE_NAME, retryDelay: () => 0 }),
      inspect: {
        pagesRead: () => scans,
        maxKeysPerBatchGet: () => maxKeys,
        calls: (Command) => mock.commandCalls(Command).map((call) => call.args[0].input),
      },
      cleanup: () => mock.reset(),
    };
  };

module.exports = { makeDynamoCourseStoreHarness, TABLE_NAME };
