jest.mock('@langchain/mistralai', () => ({}));
import mongoose from 'mongoose';
import { randomBytes } from 'node:crypto';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createDatasetModel, createModels, tenantStorage } from '@lorehelm/data-schemas';
import {
  setDatasetIdentity,
  resultTables,
  getResultTablePage,
  extractResultTable,
} from '../../src/agents/dataset';
import {
  seriesRequest,
  resolveSeriesPresentationQuery,
  planHourlyCall,
  selectHourlyResult,
} from '../../src/agents/timeseries';
import {
  invokeGuardedTool,
  admitToolResult,
  resultBudget,
  updateResultBudget,
} from '../../src/agents/results';
import { finalizeDelivery } from '../../src/agents/finalization';
import { reportDeliveryError } from '../../src/agents/recovery';
import { acquisitionInstruction } from '../../src/agents/narration';

process.env.MONGOMS_RUNTIME_DOWNLOAD = 'false';
let mongo: MongoMemoryServer;
const owner = {
  tenantId: 'fixture-a',
  user: 'owner-a',
  conversationId: 'conversation-a',
  messageId: 'message-a',
};
const rows = Array.from({ length: 400 }, (_, hour) => ({
  time: new Date(Date.UTC(2026, 9, 1, hour)).toISOString(),
  site: '城市甲',
  PM25: hour === 17 ? null : hour + 0.125,
}));
const result = {
  content: [
    {
      type: 'text' as const,
      text: JSON.stringify({
        metadata: {
          granularity: 'hour',
          timeField: 'time',
          entityFields: ['site'],
          metricFields: ['PM25'],
        },
        records: rows,
      }),
    },
  ],
};
beforeAll(async () => {
  mongo = await MongoMemoryServer.create({ binary: { version: '8.2.1' } });
  await mongoose.connect(mongo.getUri('dataset_fixture'));
});
afterAll(async () => {
  await mongoose.disconnect();
  await mongo?.stop();
});

test('400 full hourly records are stored independently of model output and accessible only to their owner', async () => {
  await tenantStorage.run({ tenantId: owner.tenantId, userId: owner.user }, async () => {
    const scope = {};
    setDatasetIdentity(scope, owner);
    seriesRequest(scope).query = '国庆期间的呢';
    updateResultBudget(scope, 1, 16, () => 100000);
    const response = await invokeGuardedTool({
      scope,
      key: 'fixture',
      args: {},
      invoke: async () => result,
    });
    expect(response.isError).not.toBe(true);
    expect(seriesRequest(scope).policies[0]).toMatchObject({ state: 'FULL', recordCount: 400 });
    const table = resultTables(scope)[0];
    expect(table.rowCount).toBe(400);
    const first = await getResultTablePage({ ...owner, id: table.id });
    expect(first?.rows).toHaveLength(25);
    expect(first?.rows[17][2]).toBeNull();
    const last = await getResultTablePage({ ...owner, id: table.id, offset: '375' });
    expect(last?.rows.at(-1)).toEqual([rows[399].time, '城市甲', 399.125]);
    expect(await getResultTablePage({ ...owner, user: 'other', id: table.id })).toBeNull();
    expect(
      await getResultTablePage({ ...owner, conversationId: 'other', id: table.id }),
    ).toBeNull();
    await expect(getResultTablePage({ ...owner, id: table.id, pageSize: '400' })).rejects.toThrow(
      'INVALID_TABLE_PAGE',
    );
    reportDeliveryError(
      scope,
      Object.assign(new Error('maximum context length exceeded'), {
        code: 'context_length_exceeded',
      }),
      'MAIN_GENERATION',
      false,
    );
    const final = finalizeDelivery({ scope, parts: [], emptyFinal: true });
    expect(final.failure).toMatchObject({ status: 'PARTIAL', reason: 'CONTEXT_LIMIT' });
    expect(final.failure?.message).toContain('已取得的明细');
    expect(await getResultTablePage({ ...owner, id: table.id, offset: '375' })).toEqual(last);
  });
  const table = await tenantStorage.run({ tenantId: owner.tenantId }, () =>
    createDatasetModel(mongoose)
      .findOne({ ...owner })
      .lean(),
  );
  await tenantStorage.run({ tenantId: 'fixture-b', userId: owner.user }, async () => {
    expect(await getResultTablePage({ ...owner, tenantId: 'fixture-b', id: table!.id })).toBeNull();
  });
});

test('message deletion cleans only its matching datasets', async () => {
  await tenantStorage.run({ tenantId: owner.tenantId, userId: owner.user }, async () => {
    const models = createModels(mongoose);
    await models.Message.create({ ...owner, isCreatedByUser: false });
    const before = await createDatasetModel(mongoose).countDocuments({ ...owner });
    expect(before).toBeGreaterThan(0);
    await models.Message.deleteMany({ ...owner });
    expect(await createDatasetModel(mongoose).countDocuments({ ...owner })).toBe(0);
  });
});

test('multi-source results above old record, byte and token budgets remain complete', () => {
  const scope = {};
  updateResultBudget(scope, 1, 16, () => 1000000);
  for (let source = 0; source < 2; source++) {
    const records = Array.from({ length: 1200 }, (_, i) => ({
      i,
      original: randomBytes(600).toString('base64'),
      unique: String(i),
    }));
    const admitted = admitToolResult({
      key: String(source),
      budget: resultBudget(scope),
      result: { content: [{ type: 'text', text: JSON.stringify({ records }) }] },
    });
    expect(['FULL', 'COMPACTED']).toContain(admitted.state);
    expect(admitted.recordCount).toBe(1200);
  }
});

test('follow-ups retain presentation intent without shrinking time parameters', () => {
  const task = { rootTask: '展示十五天小时数据表格和趋势', startedAt: '', refinements: [] };
  expect(resolveSeriesPresentationQuery('国庆期间的呢', task)).toContain('表格和趋势');
  const args = {
    startTime: '2026-10-01T00:00:00Z',
    endTime: '2026-10-15T23:00:00Z',
    granularity: 'hour',
  };
  expect(planHourlyCall({ args, query: '分析十五天的峰值' })).toMatchObject({
    args,
    plan: { coverage: 'FULL', action: 'PASS' },
  });
  expect(acquisitionInstruction()).not.toMatch(/72 points|3 natural dates|admission is limited/);
});

test('precision-unsafe or duplicate-key source JSON never becomes a rounded display table', () => {
  expect(
    extractResultTable({ content: [{ type: 'text', text: '[{"v":9007199254740993}]' }] }),
  ).toBeUndefined();
  expect(
    extractResultTable({ content: [{ type: 'text', text: '[{"v":1,"v":2}]' }] }),
  ).toBeUndefined();
});

test('text source tables retain source strings and temporary tables expire under the same retention rule', async () => {
  const text =
    '历史小时空气质量｜城市甲\n' +
    rows
      .map(
        (row) =>
          `${row.time.replace('.000Z', 'Z')}\n- PM25：${row.PM25 == null ? 'null' : row.PM25} μg/m³\n`,
      )
      .join('\n');
  const parsed = extractResultTable({ content: [{ type: 'text', text }] });
  expect(parsed?.rows).toHaveLength(400);
  expect(parsed?.rows[17].at(-1)).toBe('null μg/m³');
  await tenantStorage.run({ tenantId: owner.tenantId, userId: owner.user }, async () => {
    const scope = {};
    setDatasetIdentity(scope, {
      ...owner,
      messageId: 'expired',
      expiredAt: new Date(Date.now() - 1000),
    });
    await invokeGuardedTool({ scope, key: 'expired', args: {}, invoke: async () => result });
    const table = resultTables(scope)[0];
    expect(await getResultTablePage({ ...owner, messageId: 'expired', id: table.id })).toBeNull();
    expect(createDatasetModel(mongoose).schema.indexes()).toContainEqual([
      { expiredAt: 1 },
      expect.objectContaining({ expireAfterSeconds: 0 }),
    ]);
  });
});

test('tool timeout preserves independent successful results and exposes friendly copy without raw secrets', async () => {
  const scope = {};
  const failed = await invokeGuardedTool({
    scope,
    key: 'offline',
    args: {},
    invoke: async () => {
      throw new Error('ETIMEDOUT http://private/ token=private-key');
    },
  });
  expect(failed.isError).toBe(true);
  expect(JSON.stringify(failed)).toContain('请稍后重试');
  expect(JSON.stringify(failed)).not.toMatch(/private|ETIMEDOUT|token=/);
  const success = await invokeGuardedTool({
    scope,
    key: 'online',
    args: {},
    invoke: async () => result,
  });
  expect(success.isError).not.toBe(true);
  const final = finalizeDelivery({
    scope,
    parts: [{ type: 'text', text: '已完成可用对象的分析。' }],
  });
  expect(final.failure).toBeUndefined();
  expect(final.delivery.status).toBe('PARTIAL');
  expect(JSON.stringify(final)).toContain('已完成可用对象');
});

test('charts above one renderer page retain every point in overlapping consecutive segments', () => {
  const points = Array.from({ length: 3000 }, (_, hour) => ({
    time: new Date(Date.UTC(2026, 0, 1, hour)).toISOString(),
    PM25: hour + 0.125,
    site: '城市甲',
    units: { PM25: 'μg/m³' },
  }));
  const selected = selectHourlyResult({
    query: 'PM2.5小时趋势',
    result: {
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            metadata: {
              granularity: 'hour',
              timeField: 'time',
              entityFields: ['site'],
              metricFields: ['PM25'],
            },
            records: points,
          }),
        },
      ],
    },
  });
  expect(selected.selection?.selectedRecordCount).toBe(3000);
  expect(selected.charts).toHaveLength(2);
  const charts = selected.charts!.filter((chart) => chart.type === 'line');
  expect(charts.map((chart) => chart.series[0].data.length)).toEqual([2000, 1001]);
  expect([...charts[0].series[0].data, ...charts[1].series[0].data.slice(1)]).toEqual(
    points.map((point) => point.PM25),
  );
});
