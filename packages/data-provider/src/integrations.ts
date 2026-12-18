import type { ResultCell } from './dataset';
import type { WorkflowValue } from './workflows';
import type { RateChartSpec } from './ratechart';

export const DEFAULT_INTEGRATION_TIMEZONE = 'Asia/Shanghai';

export interface IntegrationChannel {
  id: string;
  name: string;
  type: 'API';
  agentId: string;
  agentName: string;
  executorName: string;
  enabled: boolean;
  publicationRevision: number;
  agentVersion: number;
  currentAgentVersion?: number;
  needsPublish: boolean;
  keyPrefix: string;
  timezone: string;
  requestsPerMinute: number;
  maxConcurrent: number;
  activeRuns: number;
  requestsThisMinute: number;
  lastRequestAt?: string;
  accessMode: 'key' | 'allowlist';
  allowedOrigins: string[];
  allowedIps: string[];
  createdAt: string;
  updatedAt: string;
}
export interface IntegrationChannelInput {
  name: string;
  agentId: string;
  timezone?: string;
  requestsPerMinute: number;
  maxConcurrent: number;
  accessMode?: 'key' | 'allowlist';
  allowedOrigins?: string[];
  allowedIps?: string[];
}
export interface IntegrationCredential {
  channel: IntegrationChannel;
  apiKey: string;
}
export type IntegrationBlock =
  | { type: 'markdown'; content: string }
  | { type: 'chart'; id: string; title: string; spec: RateChartSpec; option: WorkflowValue }
  | {
      type: 'table';
      id: string;
      title: string;
      columns: Array<{ key: string; label: string; align?: 'left' | 'center' | 'right' | null }>;
      rows: ResultCell[][];
      rowCount: number;
      offset: number;
      hasMore: boolean;
      pageUrl?: string;
    }
  | { type: 'notice'; code: string; content: string };
export interface IntegrationFile {
  fileId: string;
  fileName: string;
  contentType: string;
  size: number;
  downloadUrl: string;
}
export interface IntegrationResult {
  reply: string;
  blocks: IntegrationBlock[];
  files: IntegrationFile[];
}
export type IntegrationRunStatus =
  | 'pending'
  | 'running'
  | 'done'
  | 'partial'
  | 'error'
  | 'interrupted';
export interface IntegrationRun {
  id: string;
  sessionId: string;
  requestId: string;
  messageId: string;
  status: IntegrationRunStatus;
  publicationRevision: number;
  createdAt: string;
  completedAt?: string;
  result?: IntegrationResult;
  error?: { code: string; message: string; current?: number; limit?: number };
}
export interface IntegrationEvent {
  seq: number;
  type: 'start' | 'progress' | 'text' | 'chart' | 'table' | 'attachment' | 'end' | 'error';
  runId: string;
  sessionId: string;
  messageId: string;
  requestId: string;
  content?: string;
  mode?: 'append' | 'replace';
  block?: IntegrationBlock;
  file?: IntegrationFile;
  status?: IntegrationRunStatus;
  reply?: string;
  blocks?: IntegrationBlock[];
  files?: IntegrationFile[];
  code?: string;
  message?: string;
  current?: number;
  limit?: number;
}
export interface IntegrationChatInput {
  externalUserId: string;
  sessionId?: string;
  requestId: string;
  message: string;
  stream?: boolean;
}
export interface IntegrationSession {
  id: string;
  title: string;
  subject: string;
  publicationRevision: number;
  active: boolean;
  saved?: boolean;
  createdAt: string;
  updatedAt: string;
}
export interface IntegrationOverview {
  nextCursor: string | null;
  channels: IntegrationChannel[];
}
export interface IntegrationSessionPage {
  sessions: IntegrationSession[];
  nextCursor: string | null;
  usage?: { current: number; limit: number };
}
export interface IntegrationSessionDetail {
  sessionId: string;
  title: string;
  turns: Array<IntegrationRun & { question: string }>;
  nextCursor: string | null;
  truncated: boolean;
}
export interface IntegrationAgentOption {
  id: string;
  name: string;
}
