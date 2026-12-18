import { Schema } from 'mongoose';
import type { Model } from 'mongoose';
import type {
  WorkflowEvent,
  WorkflowExecutionIdentity,
  WorkflowRunStatus,
  WorkflowNodeStatus,
} from '@lorehelm/data-provider';

export interface WorkflowDraftRecord {
  workflowId: string;
  tenantId: string;
  ownerUserId: string;
  name: string;
  description?: string;
  publishedRevision?: number;
  deletionStartedAt?: Date;
  definitionJson: string;
  revision: number;
  publishedCount: number;
  publishedVersionId?: string;
  createdAt: Date;
  updatedAt: Date;
}
export interface WorkflowVersionRecord {
  sourceWorkflowRefs?: { workflowId: string; versionId: string }[];
  description?: string;
  sourceAssistantIds?: string[];
  workflowId: string;
  versionId: string;
  tenantId: string;
  ownerUserId: string;
  version: number;
  name: string;
  definitionJson: string;
  digest: string;
  publishedAt: Date;
  purpose?: 'release' | 'dependency' | 'debug';
  sourceRevision?: number;
}
export interface WorkflowBindingRecord {
  tenantId: string;
  assistantId: string;
  ownerUserId: string;
  mode: 'workflow' | 'legacy';
  workflowId?: string;
  versionId?: string;
  bindingVersion: number;
  assistantConfigVersion?: number;
  modelBindingDigest?: string;
  updatedAt: Date;
}
export interface WorkflowRunRecord extends WorkflowExecutionIdentity {
  activeChat?: boolean;
  resumeTurnIds?: string[];
  resultJson?: string;
  runId: string;
  ownerUserId: string;
  workflowId: string;
  versionId: string;
  version: number;
  status: WorkflowRunStatus;
  createdAt: Date;
  startedAt?: Date;
  finishedAt?: Date;
  errorCode?: string;
  sequence: number;
  leaseExpiresAt?: Date;
  cancelRequested: boolean;
  checkpointJson?: string;
  waitingJson?: string;
  resumeRevision?: number;
  resumeMessageIds?: string[];
  subworkflowCount?: number;
  subworkflowKeys?: string[];
}
export interface WorkflowNodeRecord {
  tenantId: string;
  userId: string;
  runId: string;
  nodeId: string;
  nodeType: string;
  status: WorkflowNodeStatus;
  idempotencyKey: string;
  startedAt: Date;
  finishedAt?: Date;
  errorCode?: string;
  outputJson?: string;
  inputJson?: string;
}
export interface WorkflowEventRecord extends Omit<WorkflowEvent, 'occurredAt'> {
  tenantId: string;
  userId: string;
  occurredAt: Date;
}
export interface WorkflowModels {
  Draft: Model<WorkflowDraftRecord>;
  Version: Model<WorkflowVersionRecord>;
  Binding: Model<WorkflowBindingRecord>;
  Run: Model<WorkflowRunRecord>;
  Node: Model<WorkflowNodeRecord>;
  Event: Model<WorkflowEventRecord>;
}

export function createWorkflowModels(mongoose: typeof import('mongoose')): WorkflowModels {
  const draft = new Schema<WorkflowDraftRecord>(
    {
      workflowId: { type: String, required: true, immutable: true },
      tenantId: { type: String, required: true, immutable: true },
      ownerUserId: { type: String, required: true, immutable: true },
      name: { type: String, required: true, maxlength: 160 },
      description: { type: String, maxlength: 1000 },
      publishedRevision: Number,
      deletionStartedAt: Date,
      definitionJson: { type: String, required: true },
      revision: { type: Number, required: true },
      publishedCount: { type: Number, required: true, default: 0 },
      publishedVersionId: String,
    },
    { timestamps: true, strict: 'throw' },
  );
  draft.index({ tenantId: 1, ownerUserId: 1, workflowId: 1 }, { unique: true });
  draft.index({ tenantId: 1, ownerUserId: 1, updatedAt: -1 });
  const version = new Schema<WorkflowVersionRecord>(
    {
      workflowId: { type: String, required: true, immutable: true },
      versionId: { type: String, required: true, immutable: true },
      tenantId: { type: String, required: true, immutable: true },
      ownerUserId: { type: String, required: true, immutable: true },
      version: { type: Number, required: true, immutable: true },
      name: { type: String, required: true, immutable: true },
      description: { type: String, immutable: true },
      sourceWorkflowRefs: {
        type: [{ _id: false, workflowId: String, versionId: String }],
        immutable: true,
        default: undefined,
      },
      definitionJson: { type: String, required: true, immutable: true },
      digest: { type: String, required: true, immutable: true },
      publishedAt: { type: Date, required: true, immutable: true },
      purpose: { type: String, enum: ['release', 'dependency', 'debug'], immutable: true },
      sourceRevision: { type: Number, immutable: true },
      sourceAssistantIds: { type: [String], immutable: true, default: undefined },
    },
    { strict: 'throw' },
  );
  version.index({ tenantId: 1, ownerUserId: 1, versionId: 1 }, { unique: true });
  version.index({ tenantId: 1, workflowId: 1, version: 1 }, { unique: true });
  version.pre(
    ['updateOne', 'updateMany', 'findOneAndUpdate', 'replaceOne', 'findOneAndReplace'],
    function () {
      throw new Error('WORKFLOW_VERSION_IMMUTABLE');
    },
  );
  version.pre('save', function () {
    if (!this.isNew) throw new Error('WORKFLOW_VERSION_IMMUTABLE');
  });
  const binding = new Schema<WorkflowBindingRecord>(
    {
      tenantId: { type: String, required: true, immutable: true },
      assistantId: { type: String, required: true, immutable: true },
      ownerUserId: { type: String, required: true },
      mode: { type: String, enum: ['workflow', 'legacy'], required: true },
      workflowId: String,
      versionId: String,
      bindingVersion: { type: Number, required: true },
      assistantConfigVersion: Number,
      modelBindingDigest: String,
      updatedAt: { type: Date, required: true },
    },
    { strict: 'throw' },
  );
  binding.index({ tenantId: 1, assistantId: 1 }, { unique: true });
  const run = new Schema<WorkflowRunRecord>(
    {
      tenantId: { type: String, required: true, immutable: true },
      userId: { type: String, required: true, immutable: true },
      ownerUserId: { type: String, required: true, immutable: true },
      runId: { type: String, required: true, immutable: true },
      rootRunId: { type: String, immutable: true },
      parentRunId: { type: String, immutable: true },
      parentNodeId: { type: String, immutable: true },
      depth: { type: Number, immutable: true },
      workflowId: { type: String, required: true, immutable: true },
      versionId: { type: String, required: true, immutable: true },
      version: { type: Number, required: true, immutable: true },
      assistantId: { type: String, required: true, immutable: true },
      conversationId: { type: String, required: true, immutable: true },
      messageId: { type: String, required: true, immutable: true },
      deliveryMessageId: String,
      activeChat: Boolean,
      chatTurnId: String,
      resumeTurnIds: [String],
      resultJson: String,
      status: { type: String, required: true },
      createdAt: { type: Date, required: true },
      startedAt: Date,
      finishedAt: Date,
      bindingVersion: Number,
      assistantConfigVersion: Number,
      modelBindingDigest: String,
      sequence: { type: Number, default: 0, required: true },
      leaseExpiresAt: Date,
      cancelRequested: { type: Boolean, default: false, required: true },
      errorCode: String,
      checkpointJson: String,
      waitingJson: String,
      resumeRevision: { type: Number, default: 0 },
      resumeMessageIds: [String],
      subworkflowCount: { type: Number, default: 0 },
      subworkflowKeys: [String],
    },
    { strict: 'throw' },
  );
  run.index({ tenantId: 1, userId: 1, runId: 1 }, { unique: true });
  run.index(
    { tenantId: 1, userId: 1, assistantId: 1, conversationId: 1, messageId: 1 },
    { unique: true },
  );
  run.index(
    { tenantId: 1, userId: 1, conversationId: 1, activeChat: 1 },
    { unique: true, partialFilterExpression: { activeChat: true } },
  );
  run.index(
    { tenantId: 1, userId: 1, conversationId: 1, chatTurnId: 1 },
    { unique: true, partialFilterExpression: { chatTurnId: { $type: 'string' } } },
  );
  run.index({ tenantId: 1, userId: 1, createdAt: -1 });
  run.index({ tenantId: 1, userId: 1, rootRunId: 1, createdAt: 1 });
  run.index({ status: 1, leaseExpiresAt: 1 });
  const node = new Schema<WorkflowNodeRecord>(
    {
      tenantId: { type: String, required: true, immutable: true },
      userId: { type: String, required: true, immutable: true },
      runId: { type: String, required: true, immutable: true },
      nodeId: { type: String, required: true, immutable: true },
      nodeType: { type: String, required: true, immutable: true },
      status: { type: String, required: true },
      idempotencyKey: { type: String, required: true, immutable: true },
      startedAt: { type: Date, required: true },
      finishedAt: Date,
      errorCode: String,
      outputJson: String,
      inputJson: String,
    },
    { strict: 'throw' },
  );
  node.index({ tenantId: 1, userId: 1, runId: 1, nodeId: 1 }, { unique: true });
  const event = new Schema<WorkflowEventRecord>(
    {
      tenantId: { type: String, required: true, immutable: true },
      userId: { type: String, required: true, immutable: true },
      runId: { type: String, required: true, immutable: true },
      sequence: { type: Number, required: true, immutable: true },
      rootRunId: { type: String, immutable: true },
      parentRunId: { type: String, immutable: true },
      type: { type: String, required: true, immutable: true },
      status: { type: String, required: true, immutable: true },
      nodeId: { type: String, immutable: true },
      nodeType: { type: String, immutable: true },
      occurredAt: { type: Date, required: true, immutable: true },
      durationMs: Number,
      errorCode: String,
      outputRef: String,
      outputBytes: Number,
      outputDigest: String,
      idempotencyKey: String,
      parentNodeId: String,
      childRunId: String,
      activityType: { type: String, enum: ['model', 'tool', 'subworkflow'] },
    },
    { strict: 'throw' },
  );
  event.index({ tenantId: 1, userId: 1, runId: 1, sequence: 1 }, { unique: true });
  return {
    Draft: mongoose.models.WorkflowDraft || mongoose.model('WorkflowDraft', draft),
    Version: mongoose.models.WorkflowVersion || mongoose.model('WorkflowVersion', version),
    Binding: mongoose.models.WorkflowBinding || mongoose.model('WorkflowBinding', binding),
    Run: mongoose.models.WorkflowRun || mongoose.model('WorkflowRun', run),
    Node: mongoose.models.WorkflowNode || mongoose.model('WorkflowNode', node),
    Event: mongoose.models.WorkflowEvent || mongoose.model('WorkflowEvent', event),
  };
}
