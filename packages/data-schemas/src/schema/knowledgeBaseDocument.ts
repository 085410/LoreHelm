import { Schema } from 'mongoose';
import { KnowledgeIndexingStages } from '@lorehelm/data-provider';
import type { IKnowledgeBaseDocumentDocument } from '~/types/knowledgeBase';
import { KnowledgeBaseDocumentStatuses } from '~/types/knowledgeBase';

const knowledgeBaseDocumentSchema: Schema<IKnowledgeBaseDocumentDocument> = new Schema(
  {
    indexingStatus: {
      type: String,
      enum: ['IDLE', 'RUNNING', 'CANCEL_REQUESTED', 'CANCELLING', 'CANCELLED', 'READY', 'ERROR'],
      default: 'IDLE',
    },
    indexingRunId: { type: String, maxlength: 100, default: null },
    pendingRevision: { type: String, match: /^[a-f0-9]{64}$/, default: null },
    indexingStartedAt: { type: String, default: null },
    indexingHeartbeatAt: { type: String, default: null },
    cancelRequestedAt: { type: String, default: null },
    deleteRequestedAt: { type: String, default: null },
    deleteRunId: { type: String, maxlength: 100, default: null },
    deleteReason: {
      type: String,
      enum: ['USER_CANCELLED', 'DOCUMENT_DELETED', 'KNOWLEDGE_BASE_DELETED'],
      default: null,
    },
    invalidatedIndexingRunId: { type: String, maxlength: 100, default: null },
    cleanupStatus: {
      type: String,
      enum: ['IDLE', 'PENDING', 'RUNNING', 'CLEANED', 'RETRY_REQUIRED'],
      default: 'IDLE',
    },
    cleanupUpdatedAt: { type: String, default: null },
    cleanupErrorCode: { type: String, maxlength: 120, default: null },
    indexingTerminalAt: { type: String, default: null },
    indexingConfigurationFingerprint: {
      type: String,
      match: /^[a-f0-9]{64}$/,
      default: null,
    },
    failedStage: {
      type: String,
      enum: ['PENDING', 'PARSING', 'CHUNKING', 'EMBEDDING', 'INDEXING', 'COMMITTING'],
      default: null,
    },
    indexingProgress: {
      type: new Schema(
        {
          indexingRunId: { type: String, required: true, maxlength: 100 },
          stage: { type: String, required: true, enum: KnowledgeIndexingStages },
          current: { type: Number, min: 0, default: null },
          total: { type: Number, min: 0, default: null },
          percent: { type: Number, min: 0, max: 100, default: null },
          message: { type: String, maxlength: 200, default: null },
          startedAt: { type: String, required: true },
          updatedAt: { type: String, required: true },
        },
        { _id: false },
      ),
      default: null,
    },
    parsedMetadata: {
      parserName: String,
      parserCapabilities: {
        headings: Boolean,
        lists: Boolean,
        code: Boolean,
        physicalPages: Boolean,
        tableStructure: Boolean,
        ocrUsed: Boolean,
        ocrPageCount: { type: Number, min: 0 },
        nativeTextPageCount: { type: Number, min: 0 },
      },
      sourceHash: String,
      parserVersion: String,
      chunkingVersion: String,
      capabilities: [String],
      limitations: [String],
    },
    retrievalRevision: { type: String, match: /^[a-f0-9]{64}$/, default: null },
    artifactRef: { type: String, maxlength: 1000, default: null },
    pendingArtifactRefs: { type: [String], default: undefined },
    lexicalIndexStatus: { type: String, enum: ['PENDING', 'READY', 'ERROR', null], default: null },
    platformCatalogVersion: { type: Number, min: 1, validate: Number.isInteger },
    platformSourceDocumentId: { type: Schema.Types.ObjectId, default: null },
    platformSourceRetrievalRevision: {
      type: String,
      match: /^[a-f0-9]{64}$/,
      default: null,
    },
    tenantId: { type: String, required: true, immutable: true },
    ownerUserId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      immutable: true,
    },
    knowledgeBaseId: {
      type: Schema.Types.ObjectId,
      ref: 'KnowledgeBase',
      required: true,
      immutable: true,
    },
    fileId: { type: String, required: true, immutable: true, trim: true },
    status: {
      type: String,
      enum: KnowledgeBaseDocumentStatuses,
      required: true,
      default: 'PENDING',
    },
    chunkCount: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
      validate: Number.isInteger,
    },
    indexedFingerprint: { type: String, match: /^[a-f0-9]{64}$/, default: null },
    indexedAt: { type: Date, default: null },
    errorCode: { type: String, maxlength: 120, default: null },
    errorMessage: { type: String, maxlength: 500, default: null },
  },
  { timestamps: true },
);

knowledgeBaseDocumentSchema.index({ tenantId: 1, knowledgeBaseId: 1, fileId: 1 }, { unique: true });
knowledgeBaseDocumentSchema.index({
  tenantId: 1,
  ownerUserId: 1,
  knowledgeBaseId: 1,
  updatedAt: -1,
});

export default knowledgeBaseDocumentSchema;
