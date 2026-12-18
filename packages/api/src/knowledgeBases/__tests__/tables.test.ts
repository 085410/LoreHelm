import type { KnowledgeBlock, KnowledgeManifest } from '../manifest';
import { createKnowledgeManifest, serializeKnowledgeTable } from '../manifest';
import { selectKnowledgeEvidence, fuseKnowledgeRanks } from '../evidence';
import { resolveTableEvidence, tableSelectionContext } from '../table';
import { formatKnowledgeContext } from '../agent';
import { composeKnowledgeContext } from '../composition';

jest.mock('~/mcp/registry/MCPServersRegistry', () => ({ MCPServersRegistry: {} }), {
  virtual: true,
});

jest.mock('../../businessSkills/runtime/model', () => ({
  invokeBusinessSkillRouterModel: jest.fn(),
}));

const query = 'GB 3095—2026 中 PM2.5 的浓度限值如何规定？';
const countTokens = (value: string) => Buffer.byteLength(value, 'utf8');
const table: KnowledgeBlock = {
  id: 'fixture-table',
  kind: 'table',
  tableId: 'fixture-table',
  caption: '表1 环境空气污染物基本项目浓度限值',
  text: '',
  sectionId: 'limits',
  sectionPath: ['浓度限值'],
  page: 6,
  pageStart: 6,
  pageEnd: 6,
  start: 0,
  end: 800,
  headerRows: 2,
  rows: [
    [
      '序号',
      '污染物项目',
      '平均时间',
      '过渡阶段浓度限值',
      '过渡阶段浓度限值',
      '浓度限值',
      '浓度限值',
      '单位',
    ],
    ['序号', '污染物项目', '平均时间', '一级', '二级', '一级', '二级', '单位'],
    ['5', 'PM10', '年平均', '40', '70', '40', '70', 'μg/m³'],
    ['6', '颗粒物(粒径小于等', '年平均', '15', '30', '10', '25', 'μg/m³'],
    ['6', '于 2.5 μm， PM2.5)', '日平均', '35', '60', '25', '50', 'μg/m³'],
  ],
};

const phaseRule: KnowledgeBlock = {
  id: 'phase-rule',
  kind: 'paragraph',
  sectionId: 'limits',
  sectionPath: ['浓度限值'],
  page: 7,
  start: 801,
  end: 960,
  text: '实施之日起至2030年12月31日执行表1过渡阶段浓度限值；2031年1月1日起执行表1浓度限值。',
};

async function fixture(overrides: Partial<KnowledgeBlock> = {}): Promise<KnowledgeManifest> {
  const target = { ...table, ...overrides };
  const method: KnowledgeBlock = {
    ...table,
    id: 'methods',
    tableId: 'methods',
    sectionId: 'methods',
    page: 8,
    pageStart: 8,
    pageEnd: 8,
    caption: '污染物分析方法',
    headerRows: 1,
    rows: [
      ['序号', '污染物项目', '分析方法'],
      ['6', 'PM2.5', '重量法 PM2.5 PM2.5'],
    ],
  };
  const blocks: KnowledgeBlock[] = [
    {
      id: 'caption-prose',
      kind: 'paragraph',
      text: 'PM2.5 浓度限值见表1。',
      sectionId: 'limits',
      sectionPath: ['浓度限值'],
      page: 5,
      start: 0,
      end: 20,
    },
    method,
    {
      id: 'adjacent',
      kind: 'paragraph',
      text: '邻页通用说明。'.repeat(600),
      sectionId: 'adjacent',
      sectionPath: ['通用说明'],
      page: 9,
      start: 0,
      end: 4200,
    },
    target,
  ];
  return createKnowledgeManifest(
    {
      title: 'Fixture GB 3095-2026.pdf',
      sourceHash: 'fixture',
      parserVersion: 'fixture-docling',
      capabilities: ['tables'],
      limitations: [],
      blocks,
      text: blocks.map(serializeKnowledgeTable).join('\n'),
    },
    {
      tenantId: 'fixture-tenant',
      knowledgeBaseId: 'bound-base',
      documentId: 'fixture-document',
      chunkSize: 1000,
      chunkOverlap: 100,
    },
  );
}

function select(manifest: KnowledgeManifest, tokenBudget = 12000, topK = 6) {
  const ids = manifest.chunks.map((chunk) => chunk.id);
  return selectKnowledgeEvidence({
    manifests: [manifest],
    ranks: fuseKnowledgeRanks(ids, ids),
    query,
    countTokens,
    tokenBudget,
    topK,
  });
}

describe('Table evidence', () => {
  test('Docling-shaped split row labels retain every source cell and complete header paths', async () => {
    const manifest = await fixture();
    const indexed = manifest.chunks.find((chunk) => chunk.tableId === table.tableId)!;
    expect(indexed.embeddingText).toContain('35 | 60 | 25 | 50');
    const result = select(manifest, 12000, 2);
    expect(result.evidence[0].tableId).toBe(table.tableId);
    expect(result.evidence[0]).toMatchObject({
      mode: 'TABLE',
      documentId: 'fixture-document',
      page: 6,
      tableCaption: table.caption,
    });
    const text = result.evidence[0].text;
    for (const expected of [
      '平均时间 = 年平均',
      '平均时间 = 日平均',
      '过渡阶段浓度限值 / 一级 = 15',
      '过渡阶段浓度限值 / 二级 = 30',
      '浓度限值 / 一级 = 10',
      '浓度限值 / 二级 = 25',
      '过渡阶段浓度限值 / 一级 = 35',
      '过渡阶段浓度限值 / 二级 = 60',
      '浓度限值 / 一级 = 25',
      '浓度限值 / 二级 = 50',
      '单位 = μg/m³',
    ])
      expect(text).toContain(expected);
    expect(text).not.toContain('PM10');
    expect(result.evidence.filter((item) => item.tableId === table.tableId)).toHaveLength(1);
  });

  test('day-average and grade qualifiers select the matching row and both stage columns', () => {
    const result = resolveTableEvidence(table, 'PM2.5 日平均 二级限值')!;
    expect(result.rowIndexes).toEqual([4]);
    expect(result.columnIndexes).toEqual([0, 1, 2, 4, 6, 7]);
    expect(result.text).toContain('过渡阶段浓度限值 / 二级 = 60');
    expect(result.text).toContain('浓度限值 / 二级 = 50');
    expect(result.text).not.toContain('一级 =');
    expect(result.text).not.toContain('平均时间 = 年平均');
  });

  test('generic row keys work without a sequence column or domain-specific identifiers', () => {
    const block = {
      ...table,
      headerRows: 1,
      caption: 'Widget limits',
      rows: [
        ['Item', 'Period', 'Level A', 'Level B', 'Unit'],
        ['XZ17', 'Daily', '7', '9', 'kg'],
        ['XZ17', 'Yearly', '2', '4', 'kg'],
        ['XZ170', 'Daily', '100', '200', 'kg'],
      ],
    };
    const result = resolveTableEvidence(block, 'XZ17 Daily Level B limit')!;
    expect(result.rowIndexes).toEqual([1]);
    expect(result.text).toContain('Level B = 9');
    expect(result.text).not.toContain('Level A =');
    expect(result.text).not.toContain('200');
  });

  test('direct target cells precede caption prose, method tables and adjacent pages without raising Top-K', async () => {
    const result = select(await fixture(), 12000, 1);
    expect(result.evidence).toHaveLength(1);
    expect(result.evidence[0].tableId).toBe(table.tableId);
    expect(result.diagnostics.protectedDirectTableSelected).toBe(true);
  });

  test('missing source cells stay empty and never invent fixture values', async () => {
    const rows = table.rows!.map((row, index) =>
      index < 2 ? row : row.map((cell, column) => (column >= 3 && column <= 6 ? '' : cell)),
    );
    const result = select(await fixture({ rows }));
    const target = result.evidence.find((item) => item.tableId === table.tableId)!;
    expect(target.text).toContain('[empty source cell]');
    expect(target.text).not.toMatch(/= (15|30|35|60|25|50)\b/);
    expect(resolveTableEvidence({ ...table, rows: undefined }, query)).toBeUndefined();
  });

  test('table cells and citations survive Knowledge Composition in a hybrid answer', async () => {
    const manifest = await fixture();
    const evidence = select(manifest, 12000, 1).evidence[0];
    const source = {
      ...evidence,
      knowledgeBaseId: manifest.knowledgeBaseId,
      knowledgeBaseName: 'Fixture base',
      fileId: 'fixture-file',
      filename: manifest.title,
    };
    const context = formatKnowledgeContext([source], query);
    expect(context).toContain('"pageStart":6');
    expect(context).toContain('"table":"表1');
    expect(context).toContain('过渡阶段浓度限值 / 二级 = 60');
    expect(context).toContain('MCP/tool results are authoritative business measurements');
    const mcp = { role: 'tool', content: '{"city":"武汉","PM2.5":11}' };
    const before = JSON.stringify(mcp);
    const messages = [mcp, { role: 'system', content: context }];
    expect(JSON.stringify(messages[0])).toBe(before);
    expect(context).not.toContain('"PM2.5":11');
  });

  test('tight retrieval and final composition budgets keep target rows before low-value extensions', async () => {
    const manifest = await fixture();
    const selected = select(manifest, 2500);
    expect(selected.tokens).toBeLessThanOrEqual(2500);
    expect(selected.evidence[0].tableId).toBe(table.tableId);
    const sources = selected.evidence.map((item) => ({
      ...item,
      knowledgeBaseId: manifest.knowledgeBaseId,
      knowledgeBaseName: 'Fixture',
      fileId: 'fixture-file',
      filename: manifest.title,
    }));
    const availableTokens = countTokens(formatKnowledgeContext(sources.slice(0, 1), query));
    const result = composeKnowledgeContext({
      plan: { mode: 'RETRIEVE', query },
      knowledge: { sources, metadata: [], performed: true, latencyMs: 1, reasonCode: 'RETRIEVED' },
      availableTokens,
      countTokens,
    });
    expect(result.knowledgeTokens).toBeLessThanOrEqual(availableTokens);
    expect(result.sources).toHaveLength(1);
    expect(result.sources[0].text).toContain('过渡阶段浓度限值 / 二级 = 60');
  });
  test('table-related rule prose is selected before unrelated adjacent text', async () => {
    const manifest = await fixture();
    const tableId = manifest.chunks.find((chunk) => chunk.tableId === table.tableId)!.id;
    const rules = manifest.chunks.find((chunk) => chunk.blockIds.includes('caption-prose'))!;
    const adjacent = manifest.chunks
      .filter((chunk) => chunk.sectionId === 'adjacent')
      .map((chunk) => chunk.id);
    const ranks = fuseKnowledgeRanks([...adjacent, tableId, rules.id], []);
    const result = selectKnowledgeEvidence({
      manifests: [manifest],
      ranks,
      query,
      countTokens,
      tokenBudget: 12000,
      topK: 2,
    });
    expect(result.evidence.map((item) => item.chunkId)).toEqual([tableId, rules.id]);
    expect(result.evidence[1].text).not.toContain('邻页通用说明');
  });
});

describe('Table matrix', () => {
  const matrixQuery =
    'GB 3095—2026 中 PM2.5 的年平均和日平均浓度限值分别是多少？请区分过渡阶段和正式限值。';
  const resolve = (text: string, block = table) => resolveTableEvidence(block, text, [phaseRule])!;

  test('formal single cell resolves through dated source rules without expanding siblings', () => {
    const result = resolve('PM2.5 正式二级日平均');
    expect(result.rowIndexes).toEqual([4]);
    expect(result.headerPaths).toEqual([['浓度限值', '二级']]);
    expect(result.text).toContain('浓度限值 / 二级 = 50');
    expect(result.text).not.toMatch(/= (15|30|10|25|35|60)\b/);
    expect(result.diagnostics).toMatchObject({
      selectedCellCount: 1,
      expectedCellCount: 1,
      selectionCompleteness: 'COMPLETE',
      expansionReason: 'CONTEXTUAL_HEADER_RESOLUTION',
    });
  });

  test('one group retains both requested rows without adding the other stage', () => {
    const result = resolve('PM2.5 过渡阶段年平均和日平均');
    expect(result.rowIndexes).toEqual([3, 4]);
    expect(result.headerPaths).toEqual([
      ['过渡阶段浓度限值', '一级'],
      ['过渡阶段浓度限值', '二级'],
    ]);
    expect(result.text).toContain('一级 = 15');
    expect(result.text).toContain('二级 = 30');
    expect(result.text).toContain('一级 = 35');
    expect(result.text).toContain('二级 = 60');
    expect(result.diagnostics).toMatchObject({
      selectedCellCount: 4,
      expectedCellCount: 4,
      selectedColumnGroupCount: 1,
    });
  });

  test('explicit row and group comparison covers all eight intersections with hierarchical paths', () => {
    const result = resolve(matrixQuery);
    expect(result.rowIndexes).toEqual([3, 4]);
    expect(result.headerPaths).toEqual([
      ['过渡阶段浓度限值', '一级'],
      ['过渡阶段浓度限值', '二级'],
      ['浓度限值', '一级'],
      ['浓度限值', '二级'],
    ]);
    expect(result.text.match(/(?:一级|二级) = \d+/g)).toEqual([
      '一级 = 15',
      '二级 = 30',
      '一级 = 10',
      '二级 = 25',
      '一级 = 35',
      '二级 = 60',
      '一级 = 25',
      '二级 = 50',
    ]);
    expect(result.diagnostics).toEqual({
      matchedEntityCount: 1,
      selectedRowCount: 2,
      selectedColumnGroupCount: 2,
      selectedSubcolumnCount: 2,
      selectedCellCount: 8,
      expectedCellCount: 8,
      selectionCompleteness: 'COMPLETE',
      expansionReason: 'SIBLING_GROUP_COMPLETION',
    });
    expect(result.text).not.toContain('正式限值 /');
  });

  test('one row across two groups keeps exactly four cells', () => {
    const result = resolve('PM2.5 日平均，分别给出过渡阶段和正式限值');
    expect(result.rowIndexes).toEqual([4]);
    expect(result.text.match(/(?:一级|二级) = \d+/g)).toEqual([
      '一级 = 35',
      '二级 = 60',
      '一级 = 25',
      '二级 = 50',
    ]);
    expect(result.diagnostics).toMatchObject({
      selectedCellCount: 4,
      expectedCellCount: 4,
      selectionCompleteness: 'COMPLETE',
    });
  });

  test('transition single cell never triggers sibling expansion', () => {
    const result = resolve('PM2.5 过渡阶段二级日平均是多少？');
    expect(result.headerPaths).toEqual([['过渡阶段浓度限值', '二级']]);
    expect(result.text).toContain('二级 = 60');
    expect(result.text).not.toContain('二级 = 50');
    expect(result.diagnostics.expansionReason).toBe('NONE');
  });

  test('missing group is reported partial without fabricating a sibling', () => {
    const result = resolve(matrixQuery, {
      ...table,
      rows: table.rows!.map((row) => row.filter((_cell, column) => column !== 5 && column !== 6)),
    });
    expect(result.headerPaths).toEqual([
      ['过渡阶段浓度限值', '一级'],
      ['过渡阶段浓度限值', '二级'],
    ]);
    expect(result.diagnostics).toMatchObject({
      selectedCellCount: 4,
      expectedCellCount: 8,
      selectionCompleteness: 'PARTIAL',
    });
    expect(result.text).not.toMatch(/= (10|25|50)\b/);
  });

  test('blank source intersection is partial and is never filled from sibling values', () => {
    const rows = table.rows!.map((row) => [...row]);
    rows[4][6] = '';
    const result = resolve(matrixQuery, { ...table, rows });
    expect(result.diagnostics).toMatchObject({
      selectedCellCount: 7,
      expectedCellCount: 8,
      selectionCompleteness: 'PARTIAL',
    });
    expect(result.text).toContain('浓度限值 / 二级 = [empty source cell]');
  });

  test('unequal row label lengths and literal sibling names are selected as unions', () => {
    const rows = table.rows!.map((row) => [...row]);
    rows[4][2] = '24小时平均';
    const result = resolve('PM2.5 年平均和24小时平均，区分过渡阶段浓度限值和浓度限值', {
      ...table,
      rows,
    });
    expect(result.rowIndexes).toEqual([3, 4]);
    expect(result.diagnostics.selectedCellCount).toBe(8);
  });

  test('explicit both groups works without any phase alias or prose', () => {
    const result = resolveTableEvidence(table, 'PM2.5 年平均和日平均，分别列出两套口径')!;
    expect(result.diagnostics).toMatchObject({
      selectedCellCount: 8,
      expectedCellCount: 8,
      selectionCompleteness: 'COMPLETE',
    });
  });

  test('row comparison wording does not request additional column groups', () => {
    const result = resolve('PM2.5 过渡阶段年平均和日平均，分别给出');
    expect(result.diagnostics).toMatchObject({
      selectedColumnGroupCount: 1,
      selectedCellCount: 4,
      expectedCellCount: 4,
      selectionCompleteness: 'COMPLETE',
    });
  });

  test('missing child header and a known missing row both remain incomplete', () => {
    const missingColumn = resolve(matrixQuery, {
      ...table,
      rows: table.rows!.map((row) => row.filter((_cell, column) => column !== 6)),
    });
    expect(missingColumn.diagnostics).toMatchObject({
      selectedCellCount: 6,
      expectedCellCount: 8,
      selectionCompleteness: 'PARTIAL',
    });
    const rows = table.rows!.map((row) => [...row]);
    rows[2][2] = '日平均';
    rows[3][1] = 'PM2.5';
    rows.pop();
    const missingRow = resolve(matrixQuery, { ...table, rows });
    expect(missingRow.diagnostics).toMatchObject({
      selectedRowCount: 1,
      selectedCellCount: 4,
      expectedCellCount: 8,
      selectionCompleteness: 'PARTIAL',
    });
  });

  test('three-level headers retain their parent scope when completing sibling phases', () => {
    const block: KnowledgeBlock = {
      ...table,
      caption: 'Widget thresholds',
      headerRows: 3,
      rows: [
        ['Item', 'Period', 'North', 'North', 'North', 'North', 'South', 'South', 'Unit'],
        [
          'Item',
          'Period',
          'Pilot thresholds',
          'Pilot thresholds',
          'Thresholds',
          'Thresholds',
          'Thresholds',
          'Thresholds',
          'Unit',
        ],
        [
          'Item',
          'Period',
          'Level A',
          'Level B',
          'Level A',
          'Level B',
          'Level A',
          'Level B',
          'Unit',
        ],
        ['XZ17', 'Daily', '7', '9', '3', '4', '100', '200', 'kg'],
      ],
    };
    const rule = {
      ...phaseRule,
      text: 'Until 2029-12-31 apply Pilot thresholds; from 2030-01-01 apply Thresholds.',
    };
    const result = resolveTableEvidence(
      block,
      'XZ17 North Daily Pilot and final thresholds Level B',
      [rule],
    )!;
    expect(result.headerPaths).toEqual([
      ['North', 'Pilot thresholds', 'Level B'],
      ['North', 'Thresholds', 'Level B'],
    ]);
    expect(result.diagnostics).toMatchObject({
      selectedCellCount: 2,
      expectedCellCount: 2,
      selectionCompleteness: 'COMPLETE',
    });
    expect(result.text).not.toContain('South');
    expect(result.text).not.toContain('200');
    const single = resolveTableEvidence(block, 'XZ17 North final Daily Level B', [rule])!;
    expect(single.headerPaths).toEqual([['North', 'Thresholds', 'Level B']]);
    expect(single.diagnostics).toMatchObject({
      selectedCellCount: 1,
      expectedCellCount: 1,
      selectionCompleteness: 'COMPLETE',
    });
    const both = resolveTableEvidence(block, 'XZ17 North Daily both groups Level B', [rule])!;
    expect(both.headerPaths).toEqual(result.headerPaths);
  });

  test('final-stage inference is generic and requires a complete dated relationship', () => {
    const block: KnowledgeBlock = {
      ...table,
      caption: 'Widget thresholds',
      headerRows: 2,
      rows: [
        [
          'Item',
          'Period',
          'Pilot thresholds',
          'Pilot thresholds',
          'Thresholds',
          'Thresholds',
          'Unit',
        ],
        ['Item', 'Period', 'Level A', 'Level B', 'Level A', 'Level B', 'Unit'],
        ['XZ17', 'Daily', '7', '9', '3', '4', 'kg'],
      ],
    };
    const rule = {
      ...phaseRule,
      text: 'Until 2029-12-31 apply Pilot thresholds; from 2030-01-01 apply Thresholds.',
    };
    const result = resolveTableEvidence(block, 'XZ17 final Daily Level B', [rule])!;
    expect(result.headerPaths).toEqual([['Thresholds', 'Level B']]);
    expect(result.text).toContain('Thresholds / Level B = 4');
    expect(
      resolveTableEvidence(block, 'XZ17 final Daily Level B')!.diagnostics.selectionCompleteness,
    ).toBe('PARTIAL');
  });

  test('matrix stays one compact budgeted evidence block with citation and independent MCP evidence', async () => {
    const manifest = await fixture();
    manifest.blocks.push(phaseRule);
    const target = manifest.blocks.find((block) => block.id === table.id)!;
    expect(tableSelectionContext(manifest, target)).toContain(phaseRule);
    const ids = manifest.chunks.map((chunk) => chunk.id);
    const result = selectKnowledgeEvidence({
      manifests: [manifest],
      ranks: fuseKnowledgeRanks(ids, ids),
      query: matrixQuery,
      topK: 1,
      tokenBudget: 2500,
      countTokens,
    });
    expect(result.evidence).toHaveLength(1);
    const item = result.evidence[0];
    expect(item).toMatchObject({
      tableId: table.tableId,
      documentId: 'fixture-document',
      page: 6,
      mode: 'TABLE',
      tableSelection: { selectedCellCount: 8, selectionCompleteness: 'COMPLETE' },
    });
    expect(result.tokens).toBeLessThanOrEqual(2500);
    const source = {
      ...item,
      knowledgeBaseId: manifest.knowledgeBaseId,
      knowledgeBaseName: 'Fixture',
      fileId: 'fixture-file',
      filename: manifest.title,
    };
    const context = formatKnowledgeContext([source], matrixQuery);
    const composed = composeKnowledgeContext({
      plan: { mode: 'RETRIEVE', query: matrixQuery },
      knowledge: {
        sources: [source],
        metadata: [],
        performed: true,
        latencyMs: 1,
        reasonCode: 'RETRIEVED',
      },
      availableTokens: countTokens(context),
      countTokens,
    });
    expect(composed.sources).toHaveLength(1);
    expect(composed.sources[0].text).toContain('浓度限值 / 二级 = 50');
    expect(context).toContain('"pageStart":6');
    expect(context).toContain('MCP/tool results are authoritative business measurements');
    const tool = { role: 'tool', content: '{"PM2.5":11}' };
    const messages = [tool, { role: 'system', content: context }];
    expect(messages[0]).toEqual(tool);
    expect(context).not.toContain('"PM2.5":11');
  });
});
