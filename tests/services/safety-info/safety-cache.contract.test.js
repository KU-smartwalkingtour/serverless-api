const { mockClient } = require('aws-sdk-client-mock');
const { DynamoDBDocumentClient, GetCommand, PutCommand } = require('@aws-sdk/lib-dynamodb');
const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
const {
  InMemorySafetyCache,
} = require('../../../layers/data-access/nodejs/adapters/memory/InMemorySafetyCache');
const {
  DynamoSafetyCache,
} = require('../../../layers/data-access/nodejs/adapters/dynamo/DynamoSafetyCache');

const { describeSafetyCacheContract } = require('../../contracts/safetyCache.contract');
const TABLE = 'ku-swt-test-SAFETY_CACHE';
const ddbMock = mockClient(DynamoDBDocumentClient);
afterAll(() => ddbMock.restore());

describeSafetyCacheContract(
  'InMemorySafetyCache',
  ({ now }) => {
    const store = new InMemorySafetyCache({ now });
    return { store, inspect: { isStored: (key) => store.isStored(key) } };
  },
  'memory',
);

describeSafetyCacheContract(
  'DynamoSafetyCache',
  ({ now }) => {
    const items = new Map();
    ddbMock.reset();
    ddbMock.on(GetCommand).callsFake(({ TableName, Key }) => {
      expect(TableName).toBe(TABLE);
      const item = items.get(Key.cache_key);
      return item ? { Item: structuredClone(item) } : {};
    });
    ddbMock.on(PutCommand).callsFake(({ TableName, Item }) => {
      expect(TableName).toBe(TABLE);
      items.set(Item.cache_key, structuredClone(Item));
      return {};
    });
    const client = DynamoDBDocumentClient.from(new DynamoDBClient({ region: 'ap-northeast-2' }));
    const store = new DynamoSafetyCache({ client, tableName: TABLE, now });
    return {
      store,
      inspect: {
        isStored: (key) => items.has(key),
        ttlEpochSeconds: (key) => items.get(key).ttl,
      },
      cleanup: () => client.destroy(),
    };
  },
  'dynamo',
);
