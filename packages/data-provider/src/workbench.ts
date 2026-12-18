import { z } from 'zod';
import { workflowValueSchema } from './workflows';
import { FileSources } from './types/files';
import type {
  WorkflowObject,
  WorkflowRunStatus,
  WorkflowValue,
  WorkflowWaitingInput,
} from './workflows';
import type { TFile } from './types/files';

export const agentAvatarPresetSchema = z.enum([
  'rateweave',
  'workflow',
  'bot',
  'analysis',
  'document',
  'knowledge',
]);
export function agentAvatarPresetPath(key: z.infer<typeof agentAvatarPresetSchema>): string {
  if (key === 'bot') return '/assets/agent-presets/workflow.png';
  const extension = key === 'rateweave' || key === 'workflow' ? 'png' : 'svg';
  return `/assets/agent-presets/${key}.${extension}`;
}

export const AGENT_WORKBENCH_PROMPT_DEFAULTS = {
  greeting:
    '你好！请说明需要处理的业务、地区和时间范围，我会按已授权的工作流为你查询、分析并交付结果。',
  goal: '根据用户需求和已授权的数据，完成业务查询、分析与报告，明确展示结论及必要的数据来源。',
  workflowInstructions:
    '理解用户输入并提取入口工作流要求的参数；保留用户明确提供的条件。缺少必填信息时提出具体问题，取得补充后继续原任务，不猜测城市、日期或数据。',
  outputPreferences:
    '使用简洁、专业的中文，先给结论再说明依据。按需使用表格展示数据，文件生成成功后交付真实可访问的文件，并说明数据来源和限制。',
  constraints:
    '只使用当前用户已授权的数据和工具。不得编造查询结果、来源或下载地址；数据缺失、执行失败及结果未知时如实说明。遵守节点契约，不绕过权限和沙箱限制。',
} as const;
export const agentWorkflowReferenceSchema = z
  .object({
    kind: z.enum(['draft', 'published']),
    workflowId: z.string().uuid(),
    revision: z.number().int().min(1).optional(),
    versionId: z.string().uuid().optional(),
    sourceAssistantId: z.string().min(1).max(200).optional(),
  })
  .strict();
const targetIds = z
  .array(z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/))
  .max(64)
  .default([]);
export const agentAvatarUploadSchema = z
  .object({
    kind: z.literal('upload'),
    fileId: z.string().uuid(),
    filepath: z.string().min(1).max(2048),
    source: z.nativeEnum(FileSources),
  })
  .strict();
export type AgentAvatarUpload = z.infer<typeof agentAvatarUploadSchema>;
export const agentWorkbenchConfigSchema = z
  .object({
    applicationVersion: z.literal(1).optional(),
    applicationSource: agentWorkflowReferenceSchema.optional(),
    mode: z.literal('workflow').default('workflow'),
    name: z.string().min(1).max(160),
    description: z.string().max(10000).default(''),
    greeting: z.string().max(10000).default(AGENT_WORKBENCH_PROMPT_DEFAULTS.greeting),
    conversation_starters: z.array(z.string()).default([]),
    avatar: z
      .discriminatedUnion('kind', [
        agentAvatarUploadSchema,
        z.object({ kind: z.literal('existing') }).strict(),
        z
          .object({
            kind: z.literal('preset'),
            key: agentAvatarPresetSchema,
          })
          .strict(),
      ])
      .default({ kind: 'existing' }),
    prompts: z
      .object({
        goal: z.string().max(64000).default(AGENT_WORKBENCH_PROMPT_DEFAULTS.goal),
        workflowInstructions: z
          .string()
          .max(64000)
          .default(AGENT_WORKBENCH_PROMPT_DEFAULTS.workflowInstructions),
        outputPreferences: z
          .string()
          .max(64000)
          .default(AGENT_WORKBENCH_PROMPT_DEFAULTS.outputPreferences),
        constraints: z.string().max(64000).default(AGENT_WORKBENCH_PROMPT_DEFAULTS.constraints),
      })
      .strict()
      .default({}),
    promptContextVersion: z.literal(2).optional(),
    promptBindings: z
      .object({
        goalNodeIds: targetIds,
        inputNodeIds: targetIds,
        outputNodeIds: targetIds,
        constraintNodeIds: targetIds,
      })
      .strict()
      .default({}),
    workflow: agentWorkflowReferenceSchema.optional(),
  })
  .strict();
export type AgentWorkbenchConfig = z.infer<typeof agentWorkbenchConfigSchema>;
export type WorkflowPromptTarget = {
  nodeId: string;
  name: string;
  type: 'llm' | 'agent';
  promptRole?: 'task' | 'parameter_extraction' | 'report';
  hasOutputSchema: boolean;
};
export type AgentWorkbenchPublication = {
  publicationId: string;
  revision: number;
  mode: AgentWorkbenchConfig['mode'];
  publishedAt: string;
  workflowId: string;
  versionId: string;
};
export type AgentWorkbench = {
  assistantId: string;
  revision: number;
  config: AgentWorkbenchConfig;
  published?: AgentWorkbenchPublication;
  updatedAt: string;
  migration?: { status: 'READY' | 'REQUIRED'; reason?: string; from?: 'autonomous' | 'legacy' };
};
export const agentWorkbenchDebugSchema = z
  .object({
    expectedRevision: z.number().int().min(1),
    text: z.string().max(64000).default(''),
    files: z
      .array(z.object({ file_id: z.string().min(1).max(200) }).strict())
      .max(10)
      .optional(),
    input: z.record(workflowValueSchema).optional(),
    conversationId: z.string().uuid().optional(),
    resume: z
      .object({
        runId: z.string().uuid(),
        expectedRevision: z.number().int().min(1),
        input: z.record(workflowValueSchema),
      })
      .strict()
      .optional(),
  })
  .strict();
export type AgentWorkbenchDebugInput = z.infer<typeof agentWorkbenchDebugSchema>;
export type AgentWorkbenchDebugResult = {
  runId: string;
  status: WorkflowRunStatus;
  text: string;
  files: TFile[];
  conversationId: string;
  versionId: string;
  draftRevision: number;
  waiting?: WorkflowWaitingInput;
  output?: WorkflowValue;
  input?: WorkflowObject;
  errorCode?: string;
};
