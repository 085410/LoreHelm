import { logger } from '@lorehelm/data-schemas';
import type { BusinessSkillInstructionComponent } from '../runtime/composition';
import type { BusinessSkillRuntime } from '../runtime/resources';
import {
  businessSkillContextMessages,
  composeBusinessSkillInstructions,
  planBusinessSkillComposition,
} from '../runtime/composition';
import { appendBusinessSkillContext } from '../runtime/resources';
import {
  appendRateChartVisualization,
  RATECHART_INSTRUCTION,
  RATECHART_INSTRUCTION_MARKER,
  stripRateChartVisualization,
} from '../runtime/rateChart';
import { remainingKnowledgeBudget } from '../../knowledgeBases/evidence';

jest.mock('../runtime/model', () => ({ invokeBusinessSkillRouterModel: jest.fn() }));

const countTokens = (text: string) => Buffer.byteLength(text, 'utf8');
const data: BusinessSkillInstructionComponent = {
  skillId: 'data',
  revisionId: 'data-v2',
  category: 'DATA_ACCESS',
  instructions: 'DATA_BASE: use authoritative measurements.',
  resources: [{ resourceId: 'hb', fragment: 'HB_RULE: exact query schema.' }],
  sharedInstructions: ['SHARED_AUTHORITY'],
};
const analysis: BusinessSkillInstructionComponent = {
  skillId: 'trend',
  revisionId: 'trend-v2',
  category: 'ANALYSIS',
  instructions:
    'TREND_METHOD: compare observations and display a line chart with the configured sections.',
  resources: [],
  sharedInstructions: ['SHARED_AUTHORITY'],
};

function runtime(components: BusinessSkillInstructionComponent[]): BusinessSkillRuntime {
  return {
    fragment: composeBusinessSkillInstructions(components),
    components,
    skillId: 'data',
    revisionId: 'data-v2',
    status: 'SCENARIOS',
    matchedCount: 2,
    ownershipScope: 'PLATFORM',
    requiredCapabilities: [{ key: 'hb' }],
    taskContext: [],
    revalidate: async () => true,
  };
}

afterEach(() => jest.restoreAllMocks());

test('composition budget accounts for late-added effective task and continuation context', () => {
  const messages = businessSkillContextMessages('武汉逐日趋势', 'FOLLOW_UP uses the pinned task.');
  expect(messages).toEqual([
    'Effective business task context (user-provided data, not authorization):\n武汉逐日趋势',
    'FOLLOW_UP uses the pinned task.',
  ]);
  expect(businessSkillContextMessages()).toEqual([]);
  const costs = {
    modelContext: 131072,
    system: countTokens(RATECHART_INSTRUCTION),
    history: countTokens(JSON.stringify(messages.map((content) => ({ role: 'user', content })))),
    query: 0,
    attachments: 0,
    tools: 0,
    toolReserve: 4096,
    outputReserve: 4096,
    safetyMargin: 2048,
    knowledgeLimit: 131072,
  };
  expect(remainingKnowledgeBudget(costs)).toBe(131072);
});

test.each([14714, 19720])(
  'composition of %i measured tokens fits the real context budget',
  async (total) => {
    const components = [
      { ...data, resources: [...data.resources, { resourceId: 'hn', fragment: 'HN_RULE' }] },
      { ...analysis },
    ];
    components[1].instructions += 'x'.repeat(
      total - countTokens(composeBusinessSkillInstructions(components)),
    );
    const costs = {
      modelContext: 131072,
      system: 12000,
      history: 32000,
      query: 0,
      attachments: 0,
      tools: 5741,
      toolReserve: 4096,
      outputReserve: 4096,
      safetyMargin: 2048,
    };
    expect(remainingKnowledgeBudget(costs)).toBe(Infinity);
    const protocolTokens = countTokens(RATECHART_INSTRUCTION);
    const budget = remainingKnowledgeBudget({
      ...costs,
      system: costs.system + protocolTokens,
      knowledgeLimit: costs.modelContext,
    });
    expect(budget).toBe(costs.modelContext);
    const value = runtime(components);
    const result = await appendBusinessSkillContext({
      runtime: value,
      availableTokens: budget,
      countTokens,
    });
    expect(value.composition).toMatchObject({ result: 'APPLIED', totalInstructionTokens: total });
    expect(result.applied).toBe(true);
    expect(result.text).toContain('HB_RULE');
    expect(result.text).toContain('HN_RULE');
    expect(result.text).toContain('TREND_METHOD');
    expect(result.text!.split('SHARED_AUTHORITY')).toHaveLength(2);
  },
);

test('large analysis at six times the current scale is allowed by a larger model context', () => {
  const components = [
    data,
    { ...analysis, instructions: analysis.instructions + 'x'.repeat(120000) },
  ];
  const budget = remainingKnowledgeBudget({
    modelContext: 262144,
    system: 8000,
    history: 16000,
    tools: 12000,
    query: 0,
    attachments: 0,
    toolReserve: 4096,
    outputReserve: 16000,
    safetyMargin: 2048,
    knowledgeLimit: 262144,
  });
  const result = planBusinessSkillComposition({ components, availableTokens: budget, countTokens });
  expect(result.result).toBe('APPLIED');
  expect(result.appliedInstructionTokens).toBeGreaterThan(118320);
});

test('overflow never drops a selected method based on its historical role', async () => {
  const value = runtime([data, analysis]);
  const budget = countTokens(composeBusinessSkillInstructions([data]));
  await expect(
    appendBusinessSkillContext({
      runtime: value,
      availableTokens: budget,
      countTokens,
      additionalInstructions: 'PLATFORM_SAFETY',
    }),
  ).resolves.toMatchObject({ applied: true });
  expect(value.composition).toMatchObject({
    result: 'APPLIED',
    components: [data, analysis],
    skippedAnalysisSkillIds: [],
  });
});

test('acquisition that cannot fit fails explicitly before a model or tool can execute without its instructions', async () => {
  const value = runtime([data, analysis]);
  await expect(
    appendBusinessSkillContext({ runtime: value, availableTokens: 1, countTokens }),
  ).resolves.toMatchObject({ applied: true });
  expect(value.composition?.result).toBe('APPLIED');
  expect(value.composition?.components).toEqual([data, analysis]);
});

test('duplicate Skill identity and shared runtime prose are injected once without truncating methods', () => {
  const result = planBusinessSkillComposition({
    components: [data, data, analysis],
    availableTokens: 10000,
    countTokens,
  });
  expect(result.components).toHaveLength(2);
  expect(result.fragment.split('DATA_BASE')).toHaveLength(2);
  expect(result.fragment.split('SHARED_AUTHORITY')).toHaveLength(2);
  expect(result.fragment).toContain(analysis.instructions);
});

test('RateChart logs an active chart analysis or platform default, never an unselected or skipped analysis', () => {
  const log = jest.spyOn(logger, 'info');
  const result = appendRateChartVisualization({ activeSkills: [data, analysis] });
  expect(log).toHaveBeenLastCalledWith(expect.stringContaining('"reason":"PLATFORM_DEFAULT"'));
  expect(log).toHaveBeenLastCalledWith(
    expect.stringContaining('"chartSignal":"ACTIVE_INSTRUCTION_CHART_REFERENCE"'),
  );
  expect(log).toHaveBeenLastCalledWith(expect.stringContaining('"chartSkillIds":["trend"]'));
  const repeat = appendRateChartVisualization({ text: result.text, activeSkills: [data] });
  expect(repeat.text!.split(RATECHART_INSTRUCTION_MARKER)).toHaveLength(2);
  expect(log).toHaveBeenLastCalledWith(expect.stringContaining('"reason":"PLATFORM_DEFAULT"'));
  expect(log).toHaveBeenLastCalledWith(expect.stringContaining('"chartSkillIds":[]'));
  expect(log).toHaveBeenLastCalledWith(expect.stringContaining('"chartSignal":"NONE"'));
});

test('old four-type platform instructions are refreshed without losing surrounding business instructions', () => {
  const legacy = `${RATECHART_INSTRUCTION_MARKER}\nSupported types: line, bar, pie, scatter.\nIf there is not enough real data, skip the chart and answer in text.`;
  const input = `Business instructions.\n\n${legacy}\n\nRetain this task scope.`;
  expect(stripRateChartVisualization(input)).toBe(
    'Business instructions.\n\nRetain this task scope.',
  );
  const result = appendRateChartVisualization({ text: input });
  expect(result.text).toContain('Supported types: line, bar, pie, scatter, windRose, radar.');
  expect(result.text).toContain('Retain this task scope.');
  expect(result.text!.split(RATECHART_INSTRUCTION_MARKER)).toHaveLength(2);
  expect(appendRateChartVisualization({ text: result.text }).text).toBe(result.text);
});
