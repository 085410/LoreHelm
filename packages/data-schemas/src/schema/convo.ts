import { Schema } from 'mongoose';
import type { Query } from 'mongoose';
import { conversationPreset } from './defaults';
import { IConversation } from '~/types';

const convoSchema: Schema<IConversation> = new Schema(
  {
    conversationId: {
      type: String,
      required: true,
      index: true,
      meiliIndex: true,
    },
    integrationId: { type: String, immutable: true },
    integrationSubject: { type: String, immutable: true },
    integrationSlot: { type: Number, min: 0, max: 29, select: false },
    integrationSessionId: { type: String, immutable: true },
    historySlot: { type: Number, min: 0, max: 29, select: false },
    deletedAt: { type: Date, select: false },
    deletionDueAt: { type: Date, select: false },
    deletionAttempts: { type: Number, select: false },
    deletionFailure: { type: String, select: false },
    deletionMessages: {
      type: [{ _id: Schema.Types.ObjectId, messageId: String }],
      default: undefined,
      select: false,
    },
    deletionLease: { type: String, select: false },
    deletionIndexRevision: { type: Number, select: false },
    deletionLateMessages: { type: [String], default: undefined, select: false },
    title: {
      type: String,
      default: 'New Chat',
      meiliIndex: true,
    },
    user: {
      type: String,
      index: true,
      meiliIndex: true,
    },
    messages: [{ type: Schema.Types.ObjectId, ref: 'Message' }],
    isTemporary: {
      type: Boolean,
      default: false,
    },
    ...conversationPreset,
    agent_id: {
      type: String,
    },
    tags: {
      type: [String],
      default: [],
      meiliIndex: true,
    },
    chatProjectId: {
      type: String,
      default: null,
      index: true,
    },
    knowledgeBaseId: {
      type: String,
      default: null,
    },
    conversationMode: {
      type: String,
      enum: ['NORMAL', 'ASSISTANT'],
      immutable: true,
    },
    files: {
      type: [String],
    },
    expiredAt: {
      type: Date,
    },
    tenantId: {
      type: String,
      index: true,
    },
    pinned: {
      type: Boolean,
    },
  },
  { timestamps: true },
);

convoSchema.index(
  { tenantId: 1, user: 1, historySlot: 1 },
  {
    unique: true,
    partialFilterExpression: { historySlot: { $type: 'number' } },
    name: 'history_owner_slot',
  },
);

convoSchema.index({ expiredAt: 1 }, { expireAfterSeconds: 0 });
convoSchema.index({ deletionDueAt: 1 }, { sparse: true });
convoSchema.index({ createdAt: 1, updatedAt: 1 });
convoSchema.index({ conversationId: 1, user: 1, tenantId: 1 }, { unique: true });
convoSchema.index(
  { tenantId: 1, user: 1, integrationId: 1, integrationSubject: 1, integrationSlot: 1 },
  { unique: true, partialFilterExpression: { integrationSlot: { $type: 'number' } } },
);
convoSchema.index({ user: 1, chatProjectId: 1, updatedAt: -1, _id: -1 });
convoSchema.index({ user: 1, chatProjectId: 1, createdAt: -1, _id: -1 });

convoSchema.index({ user: 1, isTemporary: 1, expiredAt: 1 });
// index for MeiliSearch sync operations
convoSchema.index({ _meiliIndex: 1, isTemporary: 1, expiredAt: 1 });

// A deleted row reserves its original identity so a late generation cannot upsert it.
convoSchema.pre(
  /^(find|countDocuments|distinct|updateOne|updateMany|replaceOne|deleteOne|deleteMany)/,
  { query: true, document: false },
  function (this: Query<unknown, unknown>) {
    this.where({ deletedAt: { $exists: false } });
  },
);
convoSchema.pre('aggregate', function () {
  this.pipeline().unshift({ $match: { deletedAt: { $exists: false } } });
});

export default convoSchema;
