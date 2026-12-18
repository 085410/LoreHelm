import type { ExecutionStatus } from '@lorehelm/data-provider';
import type { KnowledgePlan } from '~/knowledgeBases/routing';
import type { PlannedKnowledge } from '~/knowledgeBases/execution';
import { auditEvent } from './audit';

/** Knowledge acquisition is one evidence channel, not permission to stop other authorized work. */
export function recordOrchestrationKnowledgeState(input: {
  scope: object;
  knowledgePlan: KnowledgePlan;
  knowledge: Pick<
    PlannedKnowledge,
    | 'reasonCode'
    | 'performed'
    | 'latencyMs'
    | 'failedKnowledgeBaseCount'
    | 'degradedKnowledgeBaseCount'
  >;
  admittedSourceCount: number;
}): void {
  if (input.knowledgePlan.mode === 'NONE') return;
  let status: ExecutionStatus = 'SUCCESS_NO_DATA';
  let shortSummary = '未取得足够的相关原文；回答须区分已确认内容与待核实依据';
  if (input.knowledgePlan.mode === 'METADATA_ONLY') {
    status = 'SUCCESS_WITH_DATA';
    shortSummary = '已读取当前获权的知识库目录，没有检索文档原文';
  }
  if (input.admittedSourceCount > 0) {
    status = 'SUCCESS_WITH_DATA';
    shortSummary = '已取得本轮可用的知识原文；其他能力按各自授权独立执行';
  }
  if (input.knowledge.failedKnowledgeBaseCount || input.knowledge.degradedKnowledgeBaseCount) {
    status = 'PARTIAL';
    shortSummary = '部分知识来源检索失败或改用关键词检索；已取得的获权原文继续保留';
  }
  if (input.knowledge.reasonCode === 'RETRIEVAL_FAILED') {
    status = 'FAILED';
    shortSummary = '知识检索暂未成功；其他获权能力可继续使用，相关规则依据仍需核实';
  }
  if (input.knowledge.reasonCode === 'TOKEN_BUDGET') {
    status = 'PARTIAL';
    shortSummary = '本轮未能装入所需知识原文；其他获权能力可继续使用';
  }
  auditEvent(input.scope, {
    id: 'orchestration:knowledge',
    type: 'CANDIDATES',
    title: '知识库检索',
    status,
    shortSummary,
    durationMs: input.knowledge.latencyMs,
    responsibilityHint: 'LOREHELM_RUNTIME',
    facts: [
      { key: 'channel', value: 'KNOWLEDGE' },
      { key: 'mode', value: input.knowledgePlan.mode },
      { key: 'reason', value: input.knowledge.reasonCode },
      { key: 'performed', value: input.knowledge.performed },
      { key: 'admittedSourceCount', value: input.admittedSourceCount },
      { key: 'failedKnowledgeBaseCount', value: input.knowledge.failedKnowledgeBaseCount ?? 0 },
      {
        key: 'degradedKnowledgeBaseCount',
        value: input.knowledge.degradedKnowledgeBaseCount ?? 0,
      },
      { key: 'mainGenerationAllowed', value: true },
    ],
  });
}
