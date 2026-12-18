jest.mock('@langchain/mistralai', () => ({}));

import type { BusinessSkillInstructionComponent } from '../../src/businessSkills/runtime/composition';
import type { BusinessSkillRuntime } from '../../src/businessSkills/runtime/resources';
import type { AgentKnowledgeSource } from '../../src/knowledgeBases/agent';
import {
  composeBusinessSkillInstructions,
  planBusinessSkillComposition,
} from '../../src/businessSkills/runtime/composition';
import {
  composeAssistantKnowledge,
  composeKnowledgeContext,
} from '../../src/knowledgeBases/composition';
import { remainingKnowledgeBudget } from '../../src/knowledgeBases/evidence';
import { formatKnowledgeContext } from '../../src/knowledgeBases/agent';

const countTokens = (text: string) => Buffer.byteLength(text, 'utf8');
const components: BusinessSkillInstructionComponent[] = [
  {
    skillId: 'fixture-data',
    revisionId: 'fixture-data-revision',
    category: 'DATA_ACCESS',
    instructions: 'DATA_RULE: read original observations within the requested time window.',
    resources: [
      { resourceId: 'fixture-region', fragment: 'RESOURCE_RULE: keep source identities.' },
    ],
    sharedInstructions: [],
  },
  {
    skillId: 'fixture-analysis',
    revisionId: 'fixture-analysis-revision',
    category: 'ANALYSIS',
    instructions: 'ANALYSIS_RULE: compare the observed sequence without expanding scope.',
    resources: [],
    sharedInstructions: [],
  },
];

const sources: AgentKnowledgeSource[] = [1, 2].map((index) => ({
  knowledgeBaseId: 'fixture-knowledge',
  knowledgeBaseName: 'Fixture authorized knowledge',
  fileId: 'fixture-file',
  filename: 'fixture.pdf',
  documentId: 'fixture-document',
  chunkId: `fixture-chunk-${index}`,
  text: `WHOLE_SOURCE_${index}: ${'Documentary fixture evidence. '.repeat(100)}`,
  score: 1 / index,
}));

const costs = {
  modelContext: Infinity,
  knowledgeLimit: Infinity,
  system: 1000,
  history: 3000,
  query: 0,
  attachments: 0,
  tools: 1000,
  toolReserve: 0,
  outputReserve: 4000,
  safetyMargin: 0,
};

function runtime(): BusinessSkillRuntime {
  return {
    fragment: composeBusinessSkillInstructions(components),
    components: structuredClone(components),
    skillId: components[0].skillId,
    revisionId: components[0].revisionId,
    status: 'SCENARIOS',
    matchedCount: 1,
    ownershipScope: 'PLATFORM',
    requiredCapabilities: [{ key: 'fixture-observations' }],
    taskContext: [],
    revalidate: async () => true,
  };
}

describe('unknown capacity through actual Skill and knowledge composition', () => {
  test.each([false, true])(
    'unknown model assembles complete Skills with retrieval=%s',
    async (retrieve) => {
      const active = runtime();
      const revalidate = jest.spyOn(active, 'revalidate');
      const originalCapabilities = structuredClone(active.requiredCapabilities);
      const availableTokens = remainingKnowledgeBudget(costs);
      expect(availableTokens).toBe(Infinity);
      const result = await composeAssistantKnowledge({
        runtime: active,
        additionalInstructions: 'Fixture authoritative platform safety rules.',
        availableTokens,
        countTokens,
        plan: retrieve
          ? { mode: 'RETRIEVE', query: 'Fixture documentary evidence' }
          : { mode: 'NONE' },
        knowledge: {
          sources: retrieve ? sources : [],
          metadata: [],
          performed: retrieve,
          latencyMs: 0,
          reasonCode: retrieve ? 'RETRIEVED' : 'NONE',
        },
      });
      expect(revalidate).toHaveBeenCalledTimes(1);
      expect(result.skill.applied).toBe(true);
      expect(result.skill.text).toContain('Fixture authoritative platform safety rules.');
      for (const component of components)
        expect(result.skill.text).toContain(component.instructions);
      expect(result.skill.text).toContain(components[0].resources[0].fragment);
      expect(active.composition).toMatchObject({
        result: 'APPLIED',
        instructionBudget: Infinity,
        skippedAnalysisSkillIds: [],
      });
      expect(active.requiredCapabilities).toEqual(originalCapabilities);
      expect(result.knowledge.sources).toEqual(retrieve ? sources : []);
      expect(result.knowledge.budgetResult).toBe(retrieve ? 'APPLIED' : 'NONE');
      if (retrieve) {
        for (const source of sources) expect(result.knowledge.context).toContain(source.text);
      } else expect(result.knowledge.context).toBe('');
    },
  );

  test('unknown capacity preserves a failed lifecycle revalidation instead of granting Skill injection', async () => {
    const active = runtime();
    active.revalidate = async () => false;
    const result = await composeAssistantKnowledge({
      runtime: active,
      additionalInstructions: 'Platform rules retained.',
      availableTokens: remainingKnowledgeBudget(costs),
      countTokens,
      plan: { mode: 'NONE' },
      knowledge: { sources: [], metadata: [], performed: false, latencyMs: 0, reasonCode: 'NONE' },
    });
    expect(result.skill).toEqual({ applied: false, text: 'Platform rules retained.' });
    expect(result.skill.text).not.toContain(components[0].instructions);
  });

  test('finite model and knowledge budgets retain their existing subtraction and limits', async () => {
    expect(remainingKnowledgeBudget({ ...costs, modelContext: 10000 })).toBe(Infinity);
    expect(remainingKnowledgeBudget({ ...costs, modelContext: 10000, knowledgeLimit: 500 })).toBe(
      500,
    );
    expect(remainingKnowledgeBudget({ ...costs, knowledgeLimit: 321 })).toBe(321);
    expect(remainingKnowledgeBudget({ ...costs, knowledgeLimit: undefined })).toBe(Infinity);
    const plan = { mode: 'RETRIEVE' as const, query: 'Fixture documentary evidence' };
    const knowledge = {
      sources,
      metadata: [],
      performed: true,
      latencyMs: 0,
      reasonCode: 'RETRIEVED' as const,
    };
    const result = composeKnowledgeContext({
      plan,
      knowledge,
      availableTokens: countTokens(formatKnowledgeContext([sources[0]], plan.query)),
      countTokens,
    });
    expect(result.budgetResult).toBe('APPLIED');
    expect(result.sources).toEqual(sources);
    await expect(
      composeAssistantKnowledge({
        runtime: runtime(),
        availableTokens: 10,
        countTokens,
        plan: { mode: 'NONE' },
        knowledge: {
          sources: [],
          metadata: [],
          performed: false,
          latencyMs: 0,
          reasonCode: 'NONE',
        },
      }),
    ).resolves.toMatchObject({ skill: { applied: true } });
  });

  test.each([NaN, -1, -Infinity])(
    'invalid estimates %s never remove authorized instructions or evidence',
    (invalid) => {
      expect(
        planBusinessSkillComposition({ components, availableTokens: invalid, countTokens }).result,
      ).toBe('APPLIED');
      expect(
        composeKnowledgeContext({
          plan: { mode: 'RETRIEVE', query: '' },
          knowledge: {
            sources,
            metadata: [],
            performed: true,
            latencyMs: 0,
            reasonCode: 'RETRIEVED',
          },
          availableTokens: invalid,
          countTokens,
        }).sources,
      ).toEqual(sources);
    },
  );
  test('infinite estimated cost remains advisory', () => {
    expect(remainingKnowledgeBudget({ ...costs, tools: Infinity })).toBe(Infinity);
  });
});
