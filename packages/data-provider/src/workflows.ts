import { ontologySourceIdsSchema } from './remoteKnowledge';
import { z } from 'zod';
import { workflowToolReferenceSchema } from './workflowTools';

export const WORKFLOW_MAINTENANCE = true;
export const WORKFLOW_MAINTENANCE_CODE = 'WORKFLOW_UNDER_MAINTENANCE';
export const WORKFLOW_MAINTENANCE_MESSAGE = '工作流正在升级维护，暂不可用。';

export type WorkflowValue =
  | null
  | boolean
  | number
  | string
  | WorkflowValue[]
  | { [key: string]: WorkflowValue };
export type WorkflowObject = { [key: string]: WorkflowValue };
export const workflowValueSchema: z.ZodType<WorkflowValue> = z.lazy(() =>
  z.union([
    z.null(),
    z.boolean(),
    z.number().finite(),
    z.string(),
    z.array(workflowValueSchema),
    z.record(workflowValueSchema),
  ]),
);
const identifier = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/);
const path = z
  .string()
  .max(300)
  .refine(
    (value) =>
      value === '' ||
      value
        .split('.')
        .every(
          (part) =>
            /^[A-Za-z0-9_-]+$/.test(part) &&
            !['__proto__', 'prototype', 'constructor'].includes(part),
        ),
    'Invalid data path',
  );
const conditionOperator = z.enum([
  'equals',
  'not_equals',
  'exists',
  'gt',
  'gte',
  'lt',
  'lte',
  'contains',
  'is_empty',
]);
export const workflowBindingSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('literal'), value: workflowValueSchema }).strict(),
  z.object({ kind: z.literal('input'), path, optional: z.boolean().optional() }).strict(),
  z
    .object({ kind: z.literal('node'), nodeId: identifier, path, optional: z.boolean().optional() })
    .strict(),
  z
    .object({
      kind: z.literal('branch'),
      sources: z
        .array(z.object({ nodeId: identifier, path }).strict())
        .min(2)
        .max(16),
    })
    .strict(),
]);
const conversationFields = {
  greeting: z.string().max(10000).optional(),
  conversationStarters: z.array(z.string().max(1000)).max(8).optional(),
};
const base = z.object({
  id: identifier,
  name: z.string().min(1).max(160),
  inputs: z.record(identifier, workflowBindingSchema).default({}),
  position: z.object({ x: z.number().finite(), y: z.number().finite() }).strict().optional(),
});
const domainId = z.string().regex(/^[a-f0-9]{24}$/i);
const domainSelection = z.array(z.string().min(1).max(160)).max(100);
export const workflowDomainConfigSchema = z
  .object({
    skillId: domainId,
    revisionId: domainId,
    includeInstructions: z.boolean().default(true),
    resourceKeys: domainSelection.default([]),
    capabilityKeys: domainSelection.default([]),
    mappingIds: z.array(domainId).max(100).default([]),
    parameters: z.record(workflowValueSchema).default({}),
    snapshotDigest: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
  })
  .strict();
export type WorkflowDomainConfig = z.infer<typeof workflowDomainConfigSchema>;
export type WorkflowDomainSummary = {
  skillId: string;
  name: string;
  description: string;
  revisionId: string;
};
export type WorkflowDomainDetail = Omit<WorkflowDomainSummary, 'description'> & {
  revision: number;
  instructions: string;
  resources: WorkflowValue;
  capabilities: WorkflowValue;
  toolRefs: WorkflowValue;
};
export const workflowModelSchema = z
  .object({
    provider: z.string().min(1).max(200),
    model: z.string().min(1).max(200),
    model_parameters: z.record(workflowValueSchema).default({}),
  })
  .strict();
export type WorkflowModel = z.infer<typeof workflowModelSchema>;
export const workflowModelCredentialSchema = z
  .object({
    modelServiceId: z.string().max(200),
    modelCredentialOwnerUserId: z.string().max(200),
    modelCredentialOwnerTenantId: z.string().max(200),
  })
  .strict();
const modelFields = {
  includeToolResults: z.boolean().optional(),
  finishOnToolResults: z.boolean().optional(),
  receiveAttachments: z.boolean().optional(),
  model: workflowModelSchema.optional(),
  modelCredential: workflowModelCredentialSchema.optional(),
  outputSchema: z.record(workflowValueSchema).optional(),
  context: z
    .object({
      goal: z.boolean().optional(),
      workflowInstructions: z.boolean().optional(),
      outputPreferences: z.boolean().optional(),
      constraints: z.boolean().optional(),
    })
    .strict()
    .optional(),
  promptRole: z.enum(['task', 'parameter_extraction', 'report']).optional(),
  promptSections: z
    .object({
      goal: z.string().max(64000).optional(),
      workflowInstructions: z.string().max(64000).optional(),
      outputPreferences: z.string().max(64000).optional(),
      constraints: z.string().max(64000).optional(),
    })
    .strict()
    .optional(),
};
export const workflowStartFieldSchema = z
  .object({
    name: identifier,
    label: z.string().max(160).optional(),
    type: z.enum(['string', 'number', 'boolean', 'object', 'array']),
    required: z.boolean().default(false),
    defaultValue: workflowValueSchema.optional(),
    question: z.string().max(1000).optional(),
  })
  .strict();
const inputFields = {
  fields: z.array(workflowStartFieldSchema).max(32).default([]),
  timeZone: z.enum(['Asia/Shanghai', 'UTC']).optional(),
  attachments: z
    .object({
      enabled: z.boolean(),
      kinds: z
        .array(z.enum(['document', 'image']))
        .min(1)
        .max(2),
      maxFiles: z.number().int().min(1).max(10),
      maxBytes: z
        .number()
        .int()
        .min(1024)
        .max(15 * 1024 * 1024),
      maxTextChars: z.number().int().min(100).max(200000),
      allowFileOnly: z.boolean(),
    })
    .strict()
    .optional(),
};
export const workflowNodeSchema = z.discriminatedUnion('type', [
  base
    .extend({
      type: z.literal('mcp'),
      config: z
        .object({
          serverName: z
            .string()
            .min(1)
            .max(200)
            .refine((value) => value.trim().length > 0, 'Required'),
          toolName: z
            .string()
            .min(1)
            .max(200)
            .refine((value) => value.trim().length > 0, 'Required'),
          contractFingerprint: z
            .string()
            .min(1)
            .max(200)
            .refine((value) => value.trim().length > 0, 'Required'),
          effect: z.enum(['read', 'write']),
        })
        .strict(),
    })
    .strict(),
  base
    .extend({
      type: z.literal('python'),
      config: z
        .object({
          code: z
            .string()
            .min(1)
            .max(64000)
            .refine((value) => value.trim().length > 0, 'Required'),
          imageId: z.string().min(1).max(200).optional(),
          timeoutMs: z.number().int().min(100).max(120000).optional(),
          outputSchema: z.record(workflowValueSchema).optional(),
        })
        .strict(),
    })
    .strict(),
  base
    .extend({
      type: z.literal('llm'),
      config: z
        .object({
          ...modelFields,
          ontologySourceIds: ontologySourceIdsSchema.optional(),
          tools: z
            .array(
              workflowToolReferenceSchema.refine((ref) => ref.source === 'mcp', 'MCP tools only'),
            )
            .max(32)
            .optional(),
          maxIterations: z.number().int().min(1).max(12).optional(),
          maxToolCalls: z.number().int().min(0).max(32).optional(),
          timeoutMs: z.number().int().min(100).max(300000).optional(),
          prompt: z
            .string()
            .min(1)
            .max(64000)
            .refine((value) => value.trim().length > 0, 'Required'),
        })
        .strict(),
    })
    .strict(),
  base
    .extend({
      type: z.literal('output'),
      config: z
        .object({
          format: z.enum(['text', 'structured', 'combined']).optional(),
          waitForReply: z
            .object({ question: z.string().trim().min(1).max(4000) })
            .strict()
            .optional(),
        })
        .strict(),
    })
    .strict(),
  base.extend({ type: z.literal('domain'), config: workflowDomainConfigSchema }).strict(),
  base
    .extend({
      type: z.literal('start'),
      config: z.object({ ...inputFields, ...conversationFields }).strict(),
    })
    .strict(),
  base
    .extend({
      type: z.literal('condition'),
      config: z
        .object({
          operator: conditionOperator,
          branches: z
            .array(
              z
                .object({
                  id: identifier,
                  label: z.string().min(1).max(100),
                  operator: conditionOperator,
                  left: identifier,
                  right: identifier.optional(),
                })
                .strict(),
            )
            .min(1)
            .max(12)
            .optional(),
        })
        .strict(),
    })
    .strict(),
  base
    .extend({
      type: z.literal('tool'),
      config: z.object({ tool: workflowToolReferenceSchema }).strict(),
    })
    .strict(),
  base
    .extend({
      type: z.literal('agent'),
      config: z
        .object({
          ...modelFields,
          ontologySourceIds: ontologySourceIdsSchema.optional(),
          prompt: z.string().min(1).max(64000),
          tools: z.array(workflowToolReferenceSchema).max(32).default([]),
          knowledgeBaseIds: z.array(z.string().min(1).max(200)).max(16).default([]),
          maxIterations: z.number().int().min(1).max(12).default(6),
          maxToolCalls: z.number().int().min(0).max(32).default(12),
          timeoutMs: z.number().int().min(100).max(300000).default(120000),
          inputSchema: z.record(workflowValueSchema).optional(),
        })
        .strict(),
    })
    .strict(),
  base
    .extend({
      type: z.literal('subworkflow'),
      config: z
        .object({
          workflowId: z.string().uuid(),
          versionId: z.string().uuid(),
          digest: z.string().regex(/^[a-f0-9]{64}$/),
          sourceAssistantId: z.string().min(1).max(200).optional(),
        })
        .strict(),
    })
    .strict(),
  base
    .extend({
      type: z.literal('data'),
      config: z
        .object({
          operation: z.enum(['map', 'map_items', 'parse_json', 'merge', 'cast']),
          fields: z
            .array(
              z
                .object({
                  target: identifier,
                  source: path,
                  type: z.enum(['string', 'number', 'boolean', 'object', 'array']).optional(),
                  required: z.boolean().optional(),
                })
                .strict(),
            )
            .max(100)
            .optional(),
          targetType: z.enum(['string', 'number', 'boolean', 'object', 'array']).optional(),
          outputSchema: z.record(workflowValueSchema).optional(),
        })
        .strict(),
    })
    .strict(),
  base.extend({ type: z.literal('entry'), config: z.object(conversationFields).strict() }).strict(),
  base.extend({ type: z.literal('input'), config: z.object(inputFields).strict() }).strict(),
  base.extend({ type: z.literal('end'), config: z.object({}).strict() }).strict(),
]);
export const workflowDefinitionSchema = z
  .object({
    schemaVersion: z.union([z.literal(1), z.literal(2)]),
    nodes: z.array(workflowNodeSchema).min(1).max(64),
    edges: z
      .array(
        z
          .object({
            source: identifier,
            target: identifier,
            sourceHandle: identifier.optional(),
          })
          .strict(),
      )
      .max(128),
    viewport: z
      .object({ x: z.number().finite(), y: z.number().finite(), zoom: z.number().min(0.1).max(5) })
      .strict()
      .optional(),
  })
  .strict();
export const workflowDraftNodeSchema = z.discriminatedUnion('type', [
  workflowNodeSchema.options[0].extend({
    name: z.string().max(160),
    config: workflowNodeSchema.options[0].shape.config.extend({
      serverName: z.string().max(200).default(''),
      toolName: z.string().max(200).default(''),
      contractFingerprint: z.string().max(200).default(''),
      effect: z.enum(['read', 'write']).default('read'),
    }),
  }),
  workflowNodeSchema.options[1].extend({
    name: z.string().max(160),
    config: workflowNodeSchema.options[1].shape.config.extend({
      code: z.string().max(64000).default(''),
      imageId: z.string().max(200).optional(),
    }),
  }),
  workflowNodeSchema.options[2].extend({
    name: z.string().max(160),
    config: workflowNodeSchema.options[2].shape.config.extend({
      prompt: z.string().max(64000).default(''),
    }),
  }),
  workflowNodeSchema.options[3].extend({
    name: z.string().max(160),
    config: workflowNodeSchema.options[3].shape.config.extend({
      waitForReply: z
        .object({ question: z.string().max(4000) })
        .strict()
        .optional(),
    }),
  }),
  workflowNodeSchema.options[4].extend({
    name: z.string().max(160),
    config: workflowDomainConfigSchema.extend({
      skillId: z.string().max(24).default(''),
      revisionId: z.string().max(24).default(''),
    }),
  }),
  workflowNodeSchema.options[5].extend({ name: z.string().max(160) }),
  workflowNodeSchema.options[6].extend({ name: z.string().max(160) }),
  workflowNodeSchema.options[7].extend({
    name: z.string().max(160),
    config: z
      .object({
        tool: workflowToolReferenceSchema.extend({
          resourceId: z.string().max(200),
          operation: z.string().max(200),
        }),
      })
      .strict(),
  }),
  workflowNodeSchema.options[8].extend({
    name: z.string().max(160),
    config: workflowNodeSchema.options[8].shape.config.extend({ prompt: z.string().max(64000) }),
  }),
  workflowNodeSchema.options[10].extend({ name: z.string().max(160) }),
  workflowNodeSchema.options[9].extend({
    name: z.string().max(160),
    config: workflowNodeSchema.options[9].shape.config.extend({
      workflowId: z.string().max(200),
      versionId: z.string().max(200),
      digest: z.string().max(200),
    }),
  }),
  workflowNodeSchema.options[11],
  workflowNodeSchema.options[12].extend({ name: z.string().max(160) }),
  workflowNodeSchema.options[13],
]);
export const workflowDraftSchema = workflowDefinitionSchema.extend({
  nodes: z.array(workflowDraftNodeSchema).max(64),
});
export type WorkflowInputBinding = z.infer<typeof workflowBindingSchema>;
export type WorkflowNode = z.infer<typeof workflowNodeSchema>;
export type WorkflowInputNode = Extract<WorkflowNode, { type: 'start' | 'input' }>;
export type WorkflowReply = { runId: string; revision: number; questionMessageId: string };
export type WorkflowDefinition = z.infer<typeof workflowDefinitionSchema>;
export type WorkflowIdentity = { tenantId: string; userId: string; role?: string };
export type WorkflowExecutionIdentity = WorkflowIdentity & {
  deliveryMessageId?: string;
  chatTurnId?: string;
  chatReplyTo?: string;
  assistantId: string;
  conversationId: string;
  messageId: string;
  bindingVersion?: number;
  assistantConfigVersion?: number;
  modelBindingDigest?: string;
  rootRunId?: string;
  parentRunId?: string;
  parentNodeId?: string;
  depth?: number;
};
export type WorkflowSummary = {
  workflowId: string;
  name: string;
  description?: string;
  ownerUserId?: string;
  ownerName?: string;
  permissions?: { view: boolean; use: boolean; edit: boolean; manage: boolean };
  publishedVersion?: number;
  publishedAt?: string;
  hasUnpublishedChanges?: boolean;
  assistantCount?: number;
  revision: number;
  publishedVersionId?: string;
  createdAt: string;
  updatedAt: string;
};
export type WorkflowDetail = WorkflowSummary & { definition: WorkflowDefinition };
export type WorkflowVersion = {
  sourceWorkflowRefs?: { workflowId: string; versionId: string }[];
  description?: string;
  sourceAssistantIds?: string[];
  purpose?: 'release' | 'dependency' | 'debug';
  sourceRevision?: number;
  workflowId: string;
  versionId: string;
  version: number;
  name: string;
  definition: WorkflowDefinition;
  digest: string;
  publishedAt: string;
};
export type WorkflowRunStatus =
  | 'PENDING'
  | 'RUNNING'
  | 'SUCCEEDED'
  | 'FAILED'
  | 'CANCELLED'
  | 'TIMED_OUT'
  | 'UNKNOWN'
  | 'WAITING_INPUT';
export type WorkflowNodeStatus = WorkflowRunStatus | 'SKIPPED';
export type WorkflowWaitingInput = {
  nodeId: string;
  question: string;
  fields: string[];
  fieldSchemas?: Array<{ name: string; label?: string; schema: WorkflowObject }>;
  revision: number;
};
export type WorkflowRun = {
  deliveryMessageId?: string;
  rootRunId?: string;
  parentRunId?: string;
  parentNodeId?: string;
  depth?: number;
  runId: string;
  workflowId: string;
  versionId: string;
  version: number;
  assistantId: string;
  conversationId: string;
  messageId: string;
  status: WorkflowRunStatus;
  bindingVersion?: number;
  assistantConfigVersion?: number;
  modelBindingDigest?: string;
  startedAt?: string;
  finishedAt?: string;
  createdAt: string;
  errorCode?: string;
  waiting?: WorkflowWaitingInput;
};
export type WorkflowEvent = {
  rootRunId?: string;
  parentRunId?: string;
  parentNodeId?: string;
  runId: string;
  sequence: number;
  type: 'run' | 'node';
  status: WorkflowNodeStatus;
  nodeId?: string;
  nodeType?: WorkflowNode['type'];
  occurredAt: string;
  durationMs?: number;
  errorCode?: string;
  outputRef?: string;
  outputBytes?: number;
  outputDigest?: string;
  idempotencyKey?: string;
  childRunId?: string;
  activityType?: 'model' | 'tool' | 'subworkflow';
};
export type WorkflowEventPage = { events: WorkflowEvent[]; nextCursor?: number };
export type WorkflowSaveInput = {
  workflowId?: string;
  name: string;
  description?: string;
  definition: WorkflowDefinition;
  expectedRevision?: number;
};
export type WorkflowShare = { userId: string; name: string; permission: 'view' | 'use' | 'edit' };
export type WorkflowCopyInput = {
  source: 'draft' | 'published';
  versionId?: string;
  name: string;
  description?: string;
  expectedRevision: number;
};
export type WorkflowDeletion = {
  allowed: boolean;
  reasons: { code: string; names: string[] }[];
  publishedVersions: number;
  retainedRuns: number;
  revision: number;
};
export type WorkflowPublishInput = { workflowId: string; expectedRevision: number };
export type WorkflowValidation = {
  valid: boolean;
  issues: Array<{ path: string; message: string }>;
};
export type WorkflowBinding = {
  assistantId: string;
  mode: 'workflow' | 'legacy';
  workflowId?: string;
  versionId?: string;
  bindingVersion: number;
  assistantConfigVersion?: number;
  modelBindingDigest?: string;
};
export type WorkflowMCPTool = Pick<
  Extract<WorkflowNode, { type: 'mcp' }>['config'],
  'serverName' | 'toolName' | 'contractFingerprint'
>;
