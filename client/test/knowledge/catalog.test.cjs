const { test, expect } = require('@jest/globals');
const {
  filterKnowledgeSources,
  knowledgeSourceParams,
} = require('../../src/components/RemoteKnowledge/catalog');

const sources = [
  {
    id: 'lorepier-default',
    name: 'LorePier 知识库',
    description: 'Air Quality 与专业标准',
    status: 'ready',
  },
  {
    id: 'environmental-documents',
    name: '环保知识库',
    description: '污染治理与环境监测',
    status: 'unavailable',
  },
];

test('catalog search finds authorized sources by name or description without changing source identity or status', () => {
  expect(filterKnowledgeSources(sources, '  air QUALITY ')).toEqual([sources[0]]);
  expect(filterKnowledgeSources(sources, '环保')).toEqual([sources[1]]);
  expect(filterKnowledgeSources(sources, '监测')[0]).toBe(sources[1]);
  expect(sources[1].status).toBe('unavailable');
  expect(filterKnowledgeSources(sources, '不存在')).toEqual([]);
});

test('empty catalog search keeps the authorized catalog unchanged and supports missing descriptions', () => {
  expect(filterKnowledgeSources(sources, '   ')).toBe(sources);
  expect(
    filterKnowledgeSources([{ id: 'without-description', name: '知识资料' }], '知识'),
  ).toHaveLength(1);
  expect(filterKnowledgeSources([], '知识')).toEqual([]);
});

test('source navigation starts a new source identity without retaining a prior page or graph query', () => {
  const params = knowledgeSourceParams('environmental-documents');
  expect(params.toString()).toBe('source=environmental-documents');
  expect(params.has('page')).toBe(false);
  expect(params.has('view')).toBe(false);
  expect(knowledgeSourceParams('a&source=b').get('source')).toBe('a&source=b');
});
