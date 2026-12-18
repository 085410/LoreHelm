import { Schema } from 'mongoose';
import type { Model } from 'mongoose';

export interface IntegrationChannelRecord {
  id: string;
  type: 'API';
  tenantId: string;
  ownerUserId: string;
  name: string;
  agentId: string;
  agentName: string;
  agentVersion: number;
  publicationRevision: number;
  enabled: boolean;
  keyHash: string;
  keyPrefix: string;
  keyVersion: number;
  subjectSalt: string;
  timezone?: string;
  requestsPerMinute: number;
  maxConcurrent: number;
  activeRuns: string[];
  minute: number;
  minuteRequests: number;
  lastRequestAt?: Date;
  accessMode?: 'key' | 'allowlist';
  allowedOrigins?: string[];
  allowedIps?: string[];
  createdAt: Date;
  updatedAt: Date;
}
export interface IntegrationSessionRecord {
  id: string;
  tenantId: string;
  channelId: string;
  subject: string;
  conversationId: string;
  publicationRevision: number;
  title: string;
  activeRunId: string | null;
  lastMessageId?: string;
  creationRequestId?: string;
  saved?: boolean;
  createdAt: Date;
  updatedAt: Date;
}
export interface IntegrationRunRecord {
  id: string;
  tenantId: string;
  channelId: string;
  subject: string;
  sessionId: string;
  requestId: string;
  requestDigest: string;
  inputMessageId: string;
  messageId: string;
  message: string;
  publicationRevision: number;
  keyVersion: number;
  status: 'pending' | 'running' | 'done' | 'partial' | 'error' | 'interrupted';
  sequence: number;
  resultJson?: string;
  historySaved?: boolean;
  errorJson?: string;
  deadline: Date;
  completedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}
export interface IntegrationEventRecord {
  tenantId: string;
  channelId: string;
  subject: string;
  runId: string;
  seq: number;
  json: string;
}

export function createIntegrationModels(mongoose: typeof import('mongoose')): {
  Channel: Model<IntegrationChannelRecord>;
  Session: Model<IntegrationSessionRecord>;
  Run: Model<IntegrationRunRecord>;
  Event: Model<IntegrationEventRecord>;
} {
  const channel = new Schema<IntegrationChannelRecord>(
    {
      id: { type: String, required: true, immutable: true },
      tenantId: { type: String, required: true, immutable: true },
      type: { type: String, enum: ['API'], default: 'API', immutable: true },
      ownerUserId: { type: String, required: true, immutable: true },
      name: { type: String, required: true },
      agentId: { type: String, required: true, immutable: true },
      agentName: { type: String, required: true },
      agentVersion: { type: Number, required: true },
      publicationRevision: { type: Number, default: 1 },
      enabled: { type: Boolean, default: true },
      keyHash: { type: String, required: true, select: false },
      keyPrefix: String,
      keyVersion: { type: Number, default: 1 },
      subjectSalt: { type: String, required: true, select: false },
      timezone: String,
      requestsPerMinute: { type: Number, required: true },
      maxConcurrent: { type: Number, required: true },
      activeRuns: { type: [String], default: [] },
      minute: { type: Number, default: 0 },
      minuteRequests: { type: Number, default: 0 },
      lastRequestAt: Date,
      accessMode: { type: String, enum: ['key', 'allowlist'], default: 'key' },
      allowedOrigins: { type: [String], default: [] },
      allowedIps: { type: [String], default: [] },
    },
    { timestamps: true, strict: 'throw' },
  );
  channel.index({ id: 1 }, { unique: true });
  channel.index({ keyHash: 1 }, { unique: true });
  channel.index({ tenantId: 1, ownerUserId: 1, createdAt: -1 });
  const session = new Schema<IntegrationSessionRecord>(
    {
      id: { type: String, required: true, immutable: true },
      tenantId: { type: String, required: true, immutable: true },
      channelId: { type: String, required: true, immutable: true },
      subject: { type: String, required: true, immutable: true },
      conversationId: { type: String, required: true, immutable: true },
      publicationRevision: { type: Number, required: true },
      title: String,
      activeRunId: { type: String, default: null },
      lastMessageId: String,
      creationRequestId: String,
      saved: { type: Boolean, default: true },
    },
    { timestamps: true, strict: 'throw' },
  );
  session.index({ id: 1 }, { unique: true });
  session.index({ tenantId: 1, channelId: 1, subject: 1, createdAt: -1 });
  session.index({ tenantId: 1, channelId: 1, subject: 1, updatedAt: -1, id: -1 });
  session.index(
    { tenantId: 1, channelId: 1, subject: 1, creationRequestId: 1 },
    { unique: true, partialFilterExpression: { creationRequestId: { $type: 'string' } } },
  );
  const run = new Schema<IntegrationRunRecord>(
    {
      id: { type: String, required: true, immutable: true },
      tenantId: { type: String, required: true, immutable: true },
      channelId: { type: String, required: true, immutable: true },
      subject: { type: String, required: true, immutable: true },
      sessionId: { type: String, required: true, immutable: true },
      requestId: { type: String, required: true, immutable: true },
      requestDigest: { type: String, required: true, select: false },
      inputMessageId: { type: String, required: true },
      messageId: { type: String, required: true },
      message: { type: String, required: true, select: false },
      publicationRevision: { type: Number, required: true },
      keyVersion: { type: Number, required: true },
      status: {
        type: String,
        required: true,
        enum: ['pending', 'running', 'done', 'partial', 'error', 'interrupted'],
      },
      sequence: { type: Number, default: 0 },
      resultJson: String,
      historySaved: Boolean,
      errorJson: String,
      deadline: { type: Date, required: true },
      completedAt: Date,
    },
    { timestamps: true, strict: 'throw' },
  );
  run.index({ id: 1 }, { unique: true });
  run.index({ tenantId: 1, channelId: 1, subject: 1, requestId: 1 }, { unique: true });
  run.index({ tenantId: 1, channelId: 1, sessionId: 1, createdAt: 1 });
  run.index({ status: 1, deadline: 1 });
  const event = new Schema<IntegrationEventRecord>(
    {
      tenantId: { type: String, required: true },
      channelId: { type: String, required: true },
      subject: { type: String, required: true },
      runId: { type: String, required: true },
      seq: { type: Number, required: true },
      json: { type: String, required: true },
    },
    { strict: 'throw' },
  );
  event.index({ runId: 1, seq: 1 }, { unique: true });
  return {
    Channel:
      (mongoose.models.IntegrationChannel as Model<IntegrationChannelRecord>) ||
      mongoose.model('IntegrationChannel', channel),
    Session:
      (mongoose.models.IntegrationSession as Model<IntegrationSessionRecord>) ||
      mongoose.model('IntegrationSession', session),
    Run:
      (mongoose.models.IntegrationRun as Model<IntegrationRunRecord>) ||
      mongoose.model('IntegrationRun', run),
    Event:
      (mongoose.models.IntegrationEvent as Model<IntegrationEventRecord>) ||
      mongoose.model('IntegrationEvent', event),
  };
}
