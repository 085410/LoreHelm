import type { Model, Types } from 'mongoose';
import type {
  TKnowledgeProcessingSettings,
  TKnowledgeParsedMetadata,
  TKnowledgeIndexingState,
  TKnowledgeIndexingProgress,
} from '@lorehelm/data-provider';
import type {
  IKnowledgeBaseDocument,
  IKnowledgeBaseDocumentDocument,
  KnowledgeBaseDTO,
  KnowledgeBaseAccessGrantDTO,
  KnowledgeBaseDocumentDTO,
  KnowledgeBaseDocumentStatus,
  KnowledgeBaseScope,
  KnowledgeBaseStatus,
  IKnowledgeBaseAccessGrantDocument,
} from '~/types/knowledgeBase';

export type KnowledgeBaseOwnerScope = {
  tenantId: string;
  ownerUserId: string | Types.ObjectId;
  /** Omitted for backwards-compatible PERSONAL authority. */
  scope?: KnowledgeBaseScope;
};

export type CreateKnowledgeBaseInput = {
  processingSettings?: TKnowledgeProcessingSettings;
  name: string;
  description?: string;
  embeddingProfileId: string;
  embeddingFingerprint: string;
  chunkSize: number;
  chunkOverlap: number;
  platformCatalogId?: string;
  platformCatalogVersion?: number;
  platformSourceKnowledgeBaseId?: string;
};

export type UpdateKnowledgeBaseInput = Partial<
  Pick<
    CreateKnowledgeBaseInput,
    | 'name'
    | 'description'
    | 'embeddingProfileId'
    | 'embeddingFingerprint'
    | 'chunkSize'
    | 'chunkOverlap'
    | 'processingSettings'
  >
>;

export type KnowledgeBaseStateInput = {
  expectedStatus?: KnowledgeBaseStatus;
  expectedEmbeddingProfileId?: string;
  status?: KnowledgeBaseStatus;
  embeddingFingerprint?: string;
  lastIndexedAt?: Date | null;
  lastErrorCode?: string | null;
  incrementIndexVersion?: boolean;
};

export type SwitchKnowledgeBaseEmbeddingProfileInput = {
  expectedEmbeddingProfileId: string;
  embeddingProfileId: string;
  embeddingFingerprint: string;
  status: Extract<KnowledgeBaseStatus, 'READY' | 'REINDEXING'>;
};

export type KnowledgeBaseDocumentStateInput = TKnowledgeIndexingState & {
  platformCatalogVersion?: number;
  platformSourceDocumentId?: string;
  platformSourceRetrievalRevision?: string;
  expectedIndexingRunId?: string | null;
  expectedIndexingStatus?: TKnowledgeIndexingState['indexingStatus'];
  expectedCancelRequestedAt?: string | null;
  expectedDeleteRequestedAt?: string | null;
  expectedDeleteRunId?: string | null;
  expectedConfigurationFingerprint?: string | null;
  indexingHeartbeatAt?: string;
  expectedProgressUpdatedAt?: string;
  parsedMetadata?: TKnowledgeParsedMetadata;
  retrievalRevision?: string | null;
  artifactRef?: string | null;
  pendingArtifactRefs?: string[];
  expectedErrorCode?: string | null;
  lexicalIndexStatus?: 'PENDING' | 'READY' | 'ERROR' | null;
  expectedRevision?: string | null;
  expectedStatus?: KnowledgeBaseDocumentStatus;
  status?: KnowledgeBaseDocumentStatus;
  chunkCount?: number;
  indexedFingerprint?: string | null;
  indexedAt?: Date | null;
  errorCode?: string | null;
  errorMessage?: string | null;
};

function normalizeScope(scope: KnowledgeBaseOwnerScope): {
  tenantId: string;
  ownerUserId: string;
  scope: KnowledgeBaseScope;
} {
  const tenantId = scope.tenantId.trim();
  const ownerUserId = scope.ownerUserId.toString().trim();
  if (!tenantId || !ownerUserId) {
    throw new Error('KnowledgeBase tenant and owner scope is required');
  }
  return { tenantId, ownerUserId, scope: scope.scope ?? 'PERSONAL' };
}

function resourceFilter(scope: KnowledgeBaseOwnerScope): {
  tenantId: string;
  scope: KnowledgeBaseScope;
  ownerUserId?: string;
} {
  const normalized = normalizeScope(scope);
  return normalized.scope === 'PERSONAL'
    ? normalized
    : { tenantId: normalized.tenantId, scope: normalized.scope };
}

function documentFilter(scope: KnowledgeBaseOwnerScope): {
  tenantId: string;
  ownerUserId?: string;
} {
  const normalized = normalizeScope(scope);
  return normalized.scope === 'PERSONAL'
    ? { tenantId: normalized.tenantId, ownerUserId: normalized.ownerUserId }
    : { tenantId: normalized.tenantId };
}

function toKnowledgeBaseDTO(knowledgeBase: IKnowledgeBaseDocument): KnowledgeBaseDTO {
  const processingSettings = knowledgeBase.processingSettings
    ? {
        ...(knowledgeBase.processingSettings.enhancedParsing !== undefined && {
          enhancedParsing: knowledgeBase.processingSettings.enhancedParsing,
        }),
        enhancedRetrieval: knowledgeBase.processingSettings.enhancedRetrieval,
        knowledgeTokenLimit: knowledgeBase.processingSettings.knowledgeTokenLimit,
      }
    : undefined;
  return {
    processingSettings,
    id: knowledgeBase._id.toString(),
    ownerUserId: knowledgeBase.ownerUserId.toString(),
    scope: knowledgeBase.scope,
    name: knowledgeBase.name,
    description: knowledgeBase.description ?? '',
    embeddingProfileId: knowledgeBase.embeddingProfileId.toString(),
    embeddingFingerprint: knowledgeBase.embeddingFingerprint,
    chunkSize: knowledgeBase.chunkSize,
    chunkOverlap: knowledgeBase.chunkOverlap,
    status: knowledgeBase.status,
    lastIndexedAt: knowledgeBase.lastIndexedAt ?? null,
    lastErrorCode: knowledgeBase.lastErrorCode ?? null,
    indexVersion: knowledgeBase.indexVersion,
    ...(knowledgeBase.platformCatalogId && {
      platformCatalogId: knowledgeBase.platformCatalogId.toString(),
    }),
    ...(knowledgeBase.platformCatalogVersion && {
      platformCatalogVersion: knowledgeBase.platformCatalogVersion,
    }),
    ...(knowledgeBase.platformSourceKnowledgeBaseId && {
      platformSourceKnowledgeBaseId: knowledgeBase.platformSourceKnowledgeBaseId.toString(),
    }),
    createdAt: knowledgeBase.createdAt,
    updatedAt: knowledgeBase.updatedAt,
  };
}

function toDocumentDTO(document: IKnowledgeBaseDocumentDocument): KnowledgeBaseDocumentDTO {
  return {
    availabilityStatus: document.status === 'READY' ? 'READY' : 'UNAVAILABLE',
    indexingStatus: document.indexingStatus,
    indexingRunId: document.indexingRunId,
    indexingProgress: document.indexingProgress,
    pendingRevision: document.pendingRevision,
    indexingStartedAt: document.indexingStartedAt,
    indexingHeartbeatAt: document.indexingHeartbeatAt,
    cancelRequestedAt: document.cancelRequestedAt,
    deleteRequestedAt: document.deleteRequestedAt,
    deleteRunId: document.deleteRunId,
    deleteReason: document.deleteReason,
    invalidatedIndexingRunId: document.invalidatedIndexingRunId,
    cleanupStatus: document.cleanupStatus,
    cleanupUpdatedAt: document.cleanupUpdatedAt,
    cleanupErrorCode: document.cleanupErrorCode,
    indexingTerminalAt: document.indexingTerminalAt,
    indexingConfigurationFingerprint: document.indexingConfigurationFingerprint,
    failedStage: document.failedStage,
    parsedMetadata: document.parsedMetadata,
    retrievalRevision: document.retrievalRevision ?? null,
    artifactRef: document.artifactRef ?? null,
    pendingArtifactRefs: document.pendingArtifactRefs,
    lexicalIndexStatus: document.lexicalIndexStatus ?? null,
    ...(document.platformCatalogVersion && {
      platformCatalogVersion: document.platformCatalogVersion,
    }),
    ...(document.platformSourceDocumentId && {
      platformSourceDocumentId: document.platformSourceDocumentId.toString(),
    }),
    ...(document.platformSourceRetrievalRevision && {
      platformSourceRetrievalRevision: document.platformSourceRetrievalRevision,
    }),
    id: document._id.toString(),
    knowledgeBaseId: document.knowledgeBaseId.toString(),
    fileId: document.fileId,
    status: document.status,
    chunkCount: document.chunkCount,
    indexedFingerprint: document.indexedFingerprint ?? null,
    indexedAt: document.indexedAt ?? null,
    errorCode: document.errorCode ?? null,
    errorMessage: document.errorMessage ?? null,
    createdAt: document.createdAt,
    updatedAt: document.updatedAt,
  };
}

export function createKnowledgeBaseMethods(
  mongoose: typeof import('mongoose'),
): KnowledgeBaseMethods {
  const knowledgeBases = () => mongoose.models.KnowledgeBase as Model<IKnowledgeBaseDocument>;
  const documents = () =>
    mongoose.models.KnowledgeBaseDocument as Model<IKnowledgeBaseDocumentDocument>;
  const grants = () =>
    mongoose.models.KnowledgeBaseAccessGrant as Model<IKnowledgeBaseAccessGrantDocument>;

  function objectId(id: string): Types.ObjectId | null {
    return mongoose.isObjectIdOrHexString(id) ? new mongoose.Types.ObjectId(id) : null;
  }

  async function createKnowledgeBase(
    scope: KnowledgeBaseOwnerScope,
    input: CreateKnowledgeBaseInput,
  ): Promise<KnowledgeBaseDTO> {
    const ownerScope = normalizeScope(scope);
    const profileId = objectId(input.embeddingProfileId);
    if (!profileId) {
      throw new Error('Invalid embedding profile id');
    }
    const knowledgeBase = await knowledgeBases().create({
      ...(input.processingSettings && { processingSettings: input.processingSettings }),
      ...ownerScope,
      scope: ownerScope.scope,
      name: input.name,
      description: input.description ?? '',
      embeddingProfileId: profileId,
      embeddingFingerprint: input.embeddingFingerprint,
      chunkSize: input.chunkSize,
      chunkOverlap: input.chunkOverlap,
      status: 'READY',
      lastIndexedAt: null,
      lastErrorCode: null,
      indexVersion: 1,
      ...(input.platformCatalogId && {
        platformCatalogId: objectId(input.platformCatalogId),
      }),
      ...(input.platformCatalogVersion && {
        platformCatalogVersion: input.platformCatalogVersion,
      }),
      ...(input.platformSourceKnowledgeBaseId && {
        platformSourceKnowledgeBaseId: objectId(input.platformSourceKnowledgeBaseId),
      }),
    });
    return toKnowledgeBaseDTO(knowledgeBase);
  }

  async function listKnowledgeBases(scope: KnowledgeBaseOwnerScope): Promise<KnowledgeBaseDTO[]> {
    const results = await knowledgeBases().find(resourceFilter(scope)).sort({ updatedAt: -1 });
    return results.map(toKnowledgeBaseDTO);
  }

  async function getKnowledgeBase(
    scope: KnowledgeBaseOwnerScope,
    id: string,
  ): Promise<KnowledgeBaseDTO | null> {
    const _id = objectId(id);
    if (!_id) {
      return null;
    }
    const knowledgeBase = await knowledgeBases().findOne({
      ...resourceFilter(scope),
      _id,
    });
    return knowledgeBase ? toKnowledgeBaseDTO(knowledgeBase) : null;
  }

  async function updateKnowledgeBase(
    scope: KnowledgeBaseOwnerScope,
    id: string,
    input: UpdateKnowledgeBaseInput,
  ): Promise<KnowledgeBaseDTO | null> {
    const _id = objectId(id);
    if (!_id) {
      return null;
    }
    const update: Record<string, string | number | TKnowledgeProcessingSettings> = {};
    if (input.processingSettings !== undefined)
      update.processingSettings = input.processingSettings;
    if (input.name !== undefined) update.name = input.name;
    if (input.description !== undefined) update.description = input.description;
    if (input.embeddingProfileId !== undefined) {
      const profileId = objectId(input.embeddingProfileId);
      if (!profileId) throw new Error('Invalid embedding profile id');
      update.embeddingProfileId = profileId.toString();
    }
    if (input.embeddingFingerprint !== undefined) {
      update.embeddingFingerprint = input.embeddingFingerprint;
    }
    if (input.chunkSize !== undefined) update.chunkSize = input.chunkSize;
    if (input.chunkOverlap !== undefined) update.chunkOverlap = input.chunkOverlap;

    const knowledgeBase = await knowledgeBases().findOneAndUpdate(
      { ...resourceFilter(scope), _id },
      { $set: update },
      { new: true, runValidators: true },
    );
    return knowledgeBase ? toKnowledgeBaseDTO(knowledgeBase) : null;
  }

  async function setKnowledgeBaseState(
    scope: KnowledgeBaseOwnerScope,
    id: string,
    input: KnowledgeBaseStateInput,
  ): Promise<KnowledgeBaseDTO | null> {
    const _id = objectId(id);
    if (!_id) {
      return null;
    }
    const set: Record<string, string | Date | null> = {};
    if (input.status !== undefined) set.status = input.status;
    if (input.embeddingFingerprint !== undefined) {
      set.embeddingFingerprint = input.embeddingFingerprint;
    }
    if (input.lastIndexedAt !== undefined) set.lastIndexedAt = input.lastIndexedAt;
    if (input.lastErrorCode !== undefined) set.lastErrorCode = input.lastErrorCode;
    const update = {
      ...(Object.keys(set).length > 0 && { $set: set }),
      ...(input.incrementIndexVersion && { $inc: { indexVersion: 1 } }),
    };
    const knowledgeBase = await knowledgeBases().findOneAndUpdate(
      {
        ...resourceFilter(scope),
        _id,
        ...(input.expectedStatus !== undefined && { status: input.expectedStatus }),
        ...(input.expectedEmbeddingProfileId !== undefined && {
          embeddingProfileId: objectId(input.expectedEmbeddingProfileId),
        }),
      },
      update,
      { new: true, runValidators: true },
    );
    return knowledgeBase ? toKnowledgeBaseDTO(knowledgeBase) : null;
  }

  async function switchKnowledgeBaseEmbeddingProfile(
    scope: KnowledgeBaseOwnerScope,
    id: string,
    input: SwitchKnowledgeBaseEmbeddingProfileInput,
  ): Promise<KnowledgeBaseDTO | null> {
    const _id = objectId(id);
    const expectedProfileId = objectId(input.expectedEmbeddingProfileId);
    const profileId = objectId(input.embeddingProfileId);
    if (!_id || !expectedProfileId || !profileId) return null;
    const knowledgeBase = await knowledgeBases().findOneAndUpdate(
      {
        ...resourceFilter(scope),
        _id,
        embeddingProfileId: expectedProfileId,
        status: { $ne: 'DELETING' },
      },
      {
        $set: {
          embeddingProfileId: profileId,
          embeddingFingerprint: input.embeddingFingerprint,
          status: input.status,
          lastErrorCode: null,
          ...(input.status === 'READY' && { lastIndexedAt: null }),
        },
      },
      { new: true, runValidators: true },
    );
    return knowledgeBase ? toKnowledgeBaseDTO(knowledgeBase) : null;
  }

  async function deleteKnowledgeBaseRecord(
    scope: KnowledgeBaseOwnerScope,
    id: string,
  ): Promise<boolean> {
    const _id = objectId(id);
    if (!_id) {
      return false;
    }
    const result = await knowledgeBases().deleteOne({
      ...resourceFilter(scope),
      _id,
    });
    return result.deletedCount === 1;
  }

  async function createKnowledgeBaseDocument(
    scope: KnowledgeBaseOwnerScope,
    knowledgeBaseId: string,
    fileId: string,
  ): Promise<KnowledgeBaseDocumentDTO> {
    const ownerScope = normalizeScope(scope);
    const baseId = objectId(knowledgeBaseId);
    if (!baseId || !fileId.trim()) {
      throw new Error('Invalid knowledge base document identity');
    }
    const document = await documents().create({
      tenantId: ownerScope.tenantId,
      ownerUserId: ownerScope.ownerUserId,
      knowledgeBaseId: baseId,
      fileId,
      status: 'PENDING',
      chunkCount: 0,
      indexedFingerprint: null,
      indexedAt: null,
      errorCode: null,
      errorMessage: null,
    });
    return toDocumentDTO(document);
  }

  async function listKnowledgeBaseDocuments(
    scope: KnowledgeBaseOwnerScope,
    knowledgeBaseId: string,
  ): Promise<KnowledgeBaseDocumentDTO[]> {
    const baseId = objectId(knowledgeBaseId);
    if (!baseId) {
      return [];
    }
    const results = await documents()
      .find({ ...documentFilter(scope), knowledgeBaseId: baseId })
      .sort({ updatedAt: -1 });
    return results.map(toDocumentDTO);
  }

  async function getKnowledgeBaseDocument(
    scope: KnowledgeBaseOwnerScope,
    knowledgeBaseId: string,
    documentId: string,
  ): Promise<KnowledgeBaseDocumentDTO | null> {
    const baseId = objectId(knowledgeBaseId);
    const _id = objectId(documentId);
    if (!baseId || !_id) {
      return null;
    }
    const document = await documents().findOne({
      ...documentFilter(scope),
      _id,
      knowledgeBaseId: baseId,
    });
    return document ? toDocumentDTO(document) : null;
  }

  async function updateKnowledgeBaseDocumentState(
    scope: KnowledgeBaseOwnerScope,
    knowledgeBaseId: string,
    documentId: string,
    input: KnowledgeBaseDocumentStateInput,
  ): Promise<KnowledgeBaseDocumentDTO | null> {
    const baseId = objectId(knowledgeBaseId);
    const _id = objectId(documentId);
    if (!baseId || !_id) {
      return null;
    }
    const set: Record<
      string,
      | string
      | string[]
      | number
      | Date
      | TKnowledgeParsedMetadata
      | TKnowledgeIndexingProgress
      | null
    > = {};
    if (input.indexingStatus !== undefined) set.indexingStatus = input.indexingStatus;
    if (input.indexingRunId !== undefined) set.indexingRunId = input.indexingRunId;
    if (input.indexingProgress !== undefined) set.indexingProgress = input.indexingProgress;
    if (input.pendingRevision !== undefined) set.pendingRevision = input.pendingRevision;
    if (input.indexingStartedAt !== undefined) set.indexingStartedAt = input.indexingStartedAt;
    if (input.indexingHeartbeatAt !== undefined) {
      set.indexingHeartbeatAt = input.indexingHeartbeatAt;
      // MongoDB rejects a single update that writes both a parent path and one
      // of its children. Run creation/cancellation intentionally persists a
      // complete progress snapshot together with the heartbeat, while the
      // periodic lease heartbeat only advances the nested timestamp.
      if (input.indexingProgress === undefined) {
        set['indexingProgress.updatedAt'] = input.indexingHeartbeatAt;
      }
    }
    if (input.cancelRequestedAt !== undefined) set.cancelRequestedAt = input.cancelRequestedAt;
    if (input.deleteRequestedAt !== undefined) set.deleteRequestedAt = input.deleteRequestedAt;
    if (input.deleteRunId !== undefined) set.deleteRunId = input.deleteRunId;
    if (input.deleteReason !== undefined) set.deleteReason = input.deleteReason;
    if (input.invalidatedIndexingRunId !== undefined)
      set.invalidatedIndexingRunId = input.invalidatedIndexingRunId;
    if (input.cleanupStatus !== undefined) set.cleanupStatus = input.cleanupStatus;
    if (input.cleanupUpdatedAt !== undefined) set.cleanupUpdatedAt = input.cleanupUpdatedAt;
    if (input.cleanupErrorCode !== undefined) set.cleanupErrorCode = input.cleanupErrorCode;
    if (input.indexingTerminalAt !== undefined) set.indexingTerminalAt = input.indexingTerminalAt;
    if (input.indexingConfigurationFingerprint !== undefined)
      set.indexingConfigurationFingerprint = input.indexingConfigurationFingerprint;
    if (input.failedStage !== undefined) set.failedStage = input.failedStage;
    if (input.parsedMetadata !== undefined) set.parsedMetadata = input.parsedMetadata;
    if (input.retrievalRevision !== undefined) set.retrievalRevision = input.retrievalRevision;
    if (input.artifactRef !== undefined) set.artifactRef = input.artifactRef;
    if (input.pendingArtifactRefs !== undefined)
      set.pendingArtifactRefs = input.pendingArtifactRefs;
    if (input.lexicalIndexStatus !== undefined) set.lexicalIndexStatus = input.lexicalIndexStatus;
    if (input.platformCatalogVersion !== undefined)
      set.platformCatalogVersion = input.platformCatalogVersion;
    if (input.platformSourceDocumentId !== undefined)
      set.platformSourceDocumentId = input.platformSourceDocumentId;
    if (input.platformSourceRetrievalRevision !== undefined)
      set.platformSourceRetrievalRevision = input.platformSourceRetrievalRevision;
    if (input.status !== undefined) set.status = input.status;
    if (input.chunkCount !== undefined) set.chunkCount = input.chunkCount;
    if (input.indexedFingerprint !== undefined) {
      set.indexedFingerprint = input.indexedFingerprint;
    }
    if (input.indexedAt !== undefined) set.indexedAt = input.indexedAt;
    if (input.errorCode !== undefined) set.errorCode = input.errorCode;
    if (input.errorMessage !== undefined) set.errorMessage = input.errorMessage;
    const document = await documents().findOneAndUpdate(
      {
        ...documentFilter(scope),
        _id,
        knowledgeBaseId: baseId,
        ...(input.expectedRevision !== undefined && { retrievalRevision: input.expectedRevision }),
        ...(input.expectedIndexingRunId !== undefined && {
          indexingRunId: input.expectedIndexingRunId,
        }),
        ...(input.expectedIndexingStatus !== undefined && {
          indexingStatus: input.expectedIndexingStatus,
        }),
        ...(input.expectedCancelRequestedAt !== undefined && {
          cancelRequestedAt: input.expectedCancelRequestedAt,
        }),
        ...(input.expectedDeleteRequestedAt !== undefined && {
          deleteRequestedAt: input.expectedDeleteRequestedAt,
        }),
        ...(input.expectedDeleteRunId !== undefined && { deleteRunId: input.expectedDeleteRunId }),
        ...(input.expectedConfigurationFingerprint !== undefined && {
          indexingConfigurationFingerprint: input.expectedConfigurationFingerprint,
        }),
        ...(input.expectedProgressUpdatedAt !== undefined && {
          'indexingProgress.updatedAt': input.expectedProgressUpdatedAt,
        }),
        ...(input.expectedStatus !== undefined && { status: input.expectedStatus }),
        ...(input.expectedErrorCode !== undefined && { errorCode: input.expectedErrorCode }),
      },
      { $set: set },
      { new: true, runValidators: true },
    );
    return document ? toDocumentDTO(document) : null;
  }

  async function deleteKnowledgeBaseDocumentRecord(
    scope: KnowledgeBaseOwnerScope,
    knowledgeBaseId: string,
    documentId: string,
  ): Promise<boolean> {
    const baseId = objectId(knowledgeBaseId);
    const _id = objectId(documentId);
    if (!baseId || !_id) {
      return false;
    }
    const result = await documents().deleteOne({
      ...documentFilter(scope),
      _id,
      knowledgeBaseId: baseId,
    });
    return result.deletedCount === 1;
  }

  async function getKnowledgeBaseDocumentCounts(
    scope: KnowledgeBaseOwnerScope,
    knowledgeBaseIds: string[],
  ): Promise<Record<string, number>> {
    const ownerScope = normalizeScope(scope);
    const baseIds = knowledgeBaseIds
      .map(objectId)
      .filter((id): id is Types.ObjectId => id !== null);
    if (baseIds.length === 0) {
      return {};
    }
    const counts = await documents().aggregate<{ _id: Types.ObjectId; count: number }>([
      {
        $match: {
          tenantId: ownerScope.tenantId,
          ...(ownerScope.scope === 'PERSONAL' && {
            ownerUserId: new mongoose.Types.ObjectId(ownerScope.ownerUserId),
          }),
          knowledgeBaseId: { $in: baseIds },
          deleteRequestedAt: null,
        },
      },
      { $group: { _id: '$knowledgeBaseId', count: { $sum: 1 } } },
    ]);
    return counts.reduce<Record<string, number>>((result, item) => {
      result[item._id.toString()] = item.count;
      return result;
    }, {});
  }

  function toGrantDTO(grant: IKnowledgeBaseAccessGrantDocument): KnowledgeBaseAccessGrantDTO {
    return {
      id: grant._id.toString(),
      knowledgeBaseId: grant.knowledgeBaseId.toString(),
      userId: grant.userId.toString(),
      grantedByUserId: grant.grantedByUserId.toString(),
      createdAt: grant.createdAt,
    };
  }

  async function listKnowledgeBaseAccessGrants(
    tenantId: string,
    knowledgeBaseId: string,
  ): Promise<KnowledgeBaseAccessGrantDTO[]> {
    const baseId = objectId(knowledgeBaseId);
    if (!tenantId.trim() || !baseId) return [];
    const results = await grants()
      .find({ tenantId: tenantId.trim(), knowledgeBaseId: baseId })
      .sort({ createdAt: 1 });
    return results.map(toGrantDTO);
  }

  async function grantKnowledgeBaseAccess(input: {
    tenantId: string;
    knowledgeBaseId: string;
    userId: string;
    grantedByUserId: string;
  }): Promise<KnowledgeBaseAccessGrantDTO> {
    const knowledgeBaseId = objectId(input.knowledgeBaseId);
    const userId = objectId(input.userId);
    const grantedByUserId = objectId(input.grantedByUserId);
    if (!input.tenantId.trim() || !knowledgeBaseId || !userId || !grantedByUserId) {
      throw new Error('Invalid Knowledge Base access grant');
    }
    const grant = await grants().findOneAndUpdate(
      { tenantId: input.tenantId.trim(), knowledgeBaseId, userId },
      { $setOnInsert: { grantedByUserId } },
      { upsert: true, new: true, runValidators: true },
    );
    return toGrantDTO(grant);
  }

  async function revokeKnowledgeBaseAccess(input: {
    tenantId: string;
    knowledgeBaseId: string;
    userId: string;
  }): Promise<boolean> {
    const knowledgeBaseId = objectId(input.knowledgeBaseId);
    const userId = objectId(input.userId);
    if (!input.tenantId.trim() || !knowledgeBaseId || !userId) return false;
    const result = await grants().deleteOne({
      tenantId: input.tenantId.trim(),
      knowledgeBaseId,
      userId,
    });
    return result.deletedCount === 1;
  }

  async function hasKnowledgeBaseAccess(input: {
    tenantId: string;
    knowledgeBaseId: string;
    userId: string;
  }): Promise<boolean> {
    const knowledgeBaseId = objectId(input.knowledgeBaseId);
    const userId = objectId(input.userId);
    if (!input.tenantId.trim() || !knowledgeBaseId || !userId) return false;
    return Boolean(
      await grants().exists({ tenantId: input.tenantId.trim(), knowledgeBaseId, userId }),
    );
  }

  async function listGrantedKnowledgeBaseIds(tenantId: string, userId: string): Promise<string[]> {
    const userObjectId = objectId(userId);
    if (!tenantId.trim() || !userObjectId) return [];
    const results = await grants()
      .find({ tenantId: tenantId.trim(), userId: userObjectId })
      .select({ knowledgeBaseId: 1 });
    return results.map((grant) => grant.knowledgeBaseId.toString());
  }

  async function deleteKnowledgeBaseAccessGrants(
    tenantId: string,
    knowledgeBaseId: string,
  ): Promise<void> {
    const baseId = objectId(knowledgeBaseId);
    if (!tenantId.trim() || !baseId) return;
    await grants().deleteMany({ tenantId: tenantId.trim(), knowledgeBaseId: baseId });
  }

  return {
    createKnowledgeBase,
    listKnowledgeBases,
    getKnowledgeBase,
    updateKnowledgeBase,
    setKnowledgeBaseState,
    switchKnowledgeBaseEmbeddingProfile,
    deleteKnowledgeBaseRecord,
    createKnowledgeBaseDocument,
    listKnowledgeBaseDocuments,
    getKnowledgeBaseDocument,
    updateKnowledgeBaseDocumentState,
    deleteKnowledgeBaseDocumentRecord,
    getKnowledgeBaseDocumentCounts,
    listKnowledgeBaseAccessGrants,
    grantKnowledgeBaseAccess,
    revokeKnowledgeBaseAccess,
    hasKnowledgeBaseAccess,
    listGrantedKnowledgeBaseIds,
    deleteKnowledgeBaseAccessGrants,
  };
}

export type KnowledgeBaseMethods = {
  createKnowledgeBase(
    scope: KnowledgeBaseOwnerScope,
    input: CreateKnowledgeBaseInput,
  ): Promise<KnowledgeBaseDTO>;
  listKnowledgeBases(scope: KnowledgeBaseOwnerScope): Promise<KnowledgeBaseDTO[]>;
  getKnowledgeBase(scope: KnowledgeBaseOwnerScope, id: string): Promise<KnowledgeBaseDTO | null>;
  updateKnowledgeBase(
    scope: KnowledgeBaseOwnerScope,
    id: string,
    input: UpdateKnowledgeBaseInput,
  ): Promise<KnowledgeBaseDTO | null>;
  setKnowledgeBaseState(
    scope: KnowledgeBaseOwnerScope,
    id: string,
    input: KnowledgeBaseStateInput,
  ): Promise<KnowledgeBaseDTO | null>;
  switchKnowledgeBaseEmbeddingProfile(
    scope: KnowledgeBaseOwnerScope,
    id: string,
    input: SwitchKnowledgeBaseEmbeddingProfileInput,
  ): Promise<KnowledgeBaseDTO | null>;
  deleteKnowledgeBaseRecord(scope: KnowledgeBaseOwnerScope, id: string): Promise<boolean>;
  createKnowledgeBaseDocument(
    scope: KnowledgeBaseOwnerScope,
    knowledgeBaseId: string,
    fileId: string,
  ): Promise<KnowledgeBaseDocumentDTO>;
  listKnowledgeBaseDocuments(
    scope: KnowledgeBaseOwnerScope,
    knowledgeBaseId: string,
  ): Promise<KnowledgeBaseDocumentDTO[]>;
  getKnowledgeBaseDocument(
    scope: KnowledgeBaseOwnerScope,
    knowledgeBaseId: string,
    documentId: string,
  ): Promise<KnowledgeBaseDocumentDTO | null>;
  updateKnowledgeBaseDocumentState(
    scope: KnowledgeBaseOwnerScope,
    knowledgeBaseId: string,
    documentId: string,
    input: KnowledgeBaseDocumentStateInput,
  ): Promise<KnowledgeBaseDocumentDTO | null>;
  deleteKnowledgeBaseDocumentRecord(
    scope: KnowledgeBaseOwnerScope,
    knowledgeBaseId: string,
    documentId: string,
  ): Promise<boolean>;
  getKnowledgeBaseDocumentCounts(
    scope: KnowledgeBaseOwnerScope,
    knowledgeBaseIds: string[],
  ): Promise<Record<string, number>>;
  listKnowledgeBaseAccessGrants(
    tenantId: string,
    knowledgeBaseId: string,
  ): Promise<KnowledgeBaseAccessGrantDTO[]>;
  grantKnowledgeBaseAccess(input: {
    tenantId: string;
    knowledgeBaseId: string;
    userId: string;
    grantedByUserId: string;
  }): Promise<KnowledgeBaseAccessGrantDTO>;
  revokeKnowledgeBaseAccess(input: {
    tenantId: string;
    knowledgeBaseId: string;
    userId: string;
  }): Promise<boolean>;
  hasKnowledgeBaseAccess(input: {
    tenantId: string;
    knowledgeBaseId: string;
    userId: string;
  }): Promise<boolean>;
  listGrantedKnowledgeBaseIds(tenantId: string, userId: string): Promise<string[]>;
  deleteKnowledgeBaseAccessGrants(tenantId: string, knowledgeBaseId: string): Promise<void>;
};
