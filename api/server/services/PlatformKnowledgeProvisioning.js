const { v4: uuidv4 } = require('uuid');
const mongoose = require('mongoose');
const { FileContext } = require('@lorehelm/data-provider');
const {
  createKnowledgeBaseRagClient,
  createKnowledgeManifest,
  indexKnowledgeManifest,
  withKnowledgeBaseLifecycle,
} = require('@lorehelm/api');
const { logger, runAsSystem, tenantStorage } = require('@lorehelm/data-schemas');
const { getAppConfig } = require('~/server/services/Config');
const { getStrategyFunctions } = require('~/server/services/Files/strategies');
const db = require('~/models');
const processing = require('./KnowledgeProcessing');

const rag = createKnowledgeBaseRagClient();

function scope(tenantId, ownerUserId) {
  return { tenantId, ownerUserId, scope: 'PLATFORM_MANAGED' };
}

async function loadSource(catalog) {
  return runAsSystem(async () => {
    const sourceKnowledgeBase = await mongoose.models.KnowledgeBase.findById(
      catalog.platformKnowledgeBaseId,
    ).lean();
    if (!sourceKnowledgeBase || sourceKnowledgeBase.scope !== 'PLATFORM_MANAGED') {
      throw Object.assign(new Error('Platform knowledge source is missing'), {
        code: 'PLATFORM_KNOWLEDGE_SOURCE_MISSING',
      });
    }
    if (sourceKnowledgeBase.status !== 'READY') {
      throw Object.assign(new Error('Platform knowledge source is not ready'), {
        code: 'PLATFORM_KNOWLEDGE_SOURCE_NOT_READY',
      });
    }
    const profile = await mongoose.models.EmbeddingProfile.findOne({
      _id: sourceKnowledgeBase.embeddingProfileId,
      scope: 'PLATFORM_MANAGED',
      status: 'READY',
    }).lean();
    if (!profile || profile.embeddingFingerprint !== sourceKnowledgeBase.embeddingFingerprint) {
      throw Object.assign(new Error('Platform vector model is not ready'), {
        code: 'PLATFORM_KNOWLEDGE_PROFILE_NOT_READY',
      });
    }
    const documents = await mongoose.models.KnowledgeBaseDocument.find({
      tenantId: sourceKnowledgeBase.tenantId,
      knowledgeBaseId: sourceKnowledgeBase._id,
      status: 'READY',
      indexedFingerprint: sourceKnowledgeBase.embeddingFingerprint,
    }).lean();
    const files = documents.length
      ? await mongoose.models.File.find({
          tenantId: sourceKnowledgeBase.tenantId,
          file_id: { $in: documents.map((document) => document.fileId) },
        }).lean()
      : [];
    const fileById = new Map(files.map((file) => [file.file_id, file]));
    if (documents.some((document) => !fileById.has(document.fileId))) {
      throw Object.assign(new Error('Platform knowledge file is missing'), {
        code: 'PLATFORM_KNOWLEDGE_FILE_MISSING',
      });
    }
    return { sourceKnowledgeBase, profile, documents, fileById };
  });
}

async function openSourceFile(sourceKnowledgeBase, sourceFile, actorId) {
  const config = await getAppConfig({
    tenantId: sourceKnowledgeBase.tenantId,
    userId: actorId,
  });
  const { getDownloadStream } = getStrategyFunctions(sourceFile.source);
  if (!getDownloadStream) {
    throw Object.assign(new Error('Platform knowledge file is not readable'), {
      code: 'PLATFORM_KNOWLEDGE_FILE_UNREADABLE',
    });
  }
  return getDownloadStream(
    { config, user: { id: actorId, tenantId: sourceKnowledgeBase.tenantId } },
    sourceFile.storageKey || sourceFile.filepath,
  );
}

async function removeProvisionedDocument(tenantId, actorId, knowledgeBase, document) {
  const ownerUserId = knowledgeBase.ownerUserId.toString();
  const ownerScope = scope(tenantId, ownerUserId);
  await db.updateKnowledgeBaseDocumentState(ownerScope, knowledgeBase.id, document.id, {
    status: 'ERROR',
    errorCode: 'DOCUMENT_CLEANUP_PENDING',
  });
  try {
    await rag.deleteFile({
      principal: { tenantId, ownerUserId, actorUserId: actorId },
      fileId: document.fileId,
      retrievalRevision: document.retrievalRevision ?? undefined,
    });
  } catch {
    // Cleanup is idempotent: an already-absent revision is considered removed.
  }
  if (document.retrievalRevision) {
    await processing.lexical
      .remove({
        tenantId,
        documents: [
          {
            knowledgeBaseId: knowledgeBase.id,
            documentId: document.id,
            retrievalRevision: document.retrievalRevision,
          },
        ],
      })
      .catch(() => undefined);
    for (const ref of new Set([document.artifactRef, ...(document.pendingArtifactRefs ?? [])]))
      if (ref) await processing.artifacts.remove(ref, tenantId).catch(() => undefined);
  }
  await db.deleteFilesForTenant([document.fileId], tenantId);
  await mongoose.models.KnowledgeBaseDocument.deleteOne({
    tenantId,
    knowledgeBaseId: knowledgeBase.id,
    _id: document.id,
  });
}

async function provisionOne(input) {
  return withKnowledgeBaseLifecycle(input.catalog.platformKnowledgeBaseId.toString(), () =>
    provisionOneUnlocked(input),
  );
}

async function provisionOneUnlocked({ catalog, tenantId, actorId, publishEntitlement = true }) {
  const source = await loadSource(catalog);
  return tenantStorage.run({ tenantId, userId: actorId }, async () => {
    const existing = await mongoose.models.KnowledgeBase.findOne({
      tenantId,
      scope: 'PLATFORM_MANAGED',
      platformCatalogId: catalog._id,
    }).lean();
    if (
      existing &&
      existing.platformCatalogVersion === catalog.version &&
      existing.status === 'READY'
    ) {
      if (publishEntitlement) {
        await db.upsertTenantPlatformKnowledgeEntitlement({
          tenantId,
          catalogId: catalog._id,
          catalogVersion: catalog.version,
          provisionedKnowledgeBaseId: existing._id,
          status: 'ACTIVE',
          actorId,
          materializationStatus: 'SYNCED',
          materializationTargetVersion: catalog.version,
          materializationErrorCode: null,
          materializationFailedStage: null,
        });
      }
      return existing._id.toString();
    }
    const targetOwnerUserId = existing?.ownerUserId?.toString() ?? actorId;
    const target = existing
      ? { ...existing, id: existing._id.toString(), ownerUserId: targetOwnerUserId }
      : await db.createKnowledgeBase(scope(tenantId, targetOwnerUserId), {
          processingSettings: {
            enhancedParsing:
              source.sourceKnowledgeBase.processingSettings?.enhancedParsing === true,
            enhancedRetrieval:
              source.sourceKnowledgeBase.processingSettings?.enhancedRetrieval !== false,
            knowledgeTokenLimit:
              source.sourceKnowledgeBase.processingSettings?.knowledgeTokenLimit ?? 12000,
          },
          name: catalog.name,
          description: catalog.description ?? '',
          embeddingProfileId: source.profile._id.toString(),
          embeddingFingerprint: source.profile.embeddingFingerprint,
          chunkSize: source.sourceKnowledgeBase.chunkSize,
          chunkOverlap: source.sourceKnowledgeBase.chunkOverlap,
          platformCatalogId: catalog._id.toString(),
          platformCatalogVersion: catalog.version,
          platformSourceKnowledgeBaseId: source.sourceKnowledgeBase._id.toString(),
        });
    const targetScope = scope(tenantId, targetOwnerUserId);
    const previousDocuments = existing
      ? await db.listKnowledgeBaseDocuments(targetScope, target.id)
      : [];
    const stagedDocuments = [];
    let stage = 'SOURCE';
    let activeCommitted = false;
    let failureDocument = null;
    let failureFile = null;
    let failureTargetDocumentId = null;
    let failureTargetFileId = null;
    let embeddingBatchIndex = null;
    let embeddingBatchCount = null;
    try {
      for (const sourceDocument of source.documents) {
        const sourceFile = source.fileById.get(sourceDocument.fileId);
        failureDocument = sourceDocument;
        failureFile = sourceFile;
        const fileId = uuidv4();
        failureTargetFileId = fileId;
        await db.createTenantFile(
          {
            tenantId,
            user: targetOwnerUserId,
            file_id: fileId,
            bytes: sourceFile.bytes,
            filepath: sourceFile.filepath,
            storageKey: sourceFile.storageKey,
            storageRegion: sourceFile.storageRegion,
            filename: sourceFile.filename,
            context: FileContext.knowledge_base,
            source: sourceFile.source,
            type: sourceFile.type,
          },
          true,
        );
        const document = await db.createKnowledgeBaseDocument(targetScope, target.id, fileId);
        failureTargetDocumentId = document.id;
        stagedDocuments.push(document);
        await db.updateKnowledgeBaseDocumentState(targetScope, target.id, document.id, {
          status: 'INDEXING',
          platformCatalogVersion: catalog.version,
          platformSourceDocumentId: sourceDocument._id.toString(),
          ...(sourceDocument.retrievalRevision && {
            platformSourceRetrievalRevision: sourceDocument.retrievalRevision,
          }),
          errorCode: null,
          errorMessage: null,
        });
        const sourceManifest = sourceDocument.artifactRef
          ? await processing.artifacts.read(
              sourceDocument.artifactRef,
              source.sourceKnowledgeBase.tenantId,
            )
          : null;
        if (
          sourceManifest &&
          (sourceManifest.documentId !== sourceDocument._id.toString() ||
            sourceManifest.knowledgeBaseId !== source.sourceKnowledgeBase._id.toString() ||
            sourceManifest.retrievalRevision !== sourceDocument.retrievalRevision)
        ) {
          throw Object.assign(new Error('Invalid platform artifact revision'), {
            code: 'PLATFORM_KNOWLEDGE_SOURCE_INVALID',
          });
        }
        const manifest = sourceManifest
          ? await createKnowledgeManifest(sourceManifest, {
              tenantId,
              knowledgeBaseId: target.id,
              documentId: document.id,
              chunkSize: source.sourceKnowledgeBase.chunkSize,
              chunkOverlap: source.sourceKnowledgeBase.chunkOverlap,
            })
          : null;
        const artifactRef = manifest ? await processing.artifacts.save(manifest) : null;
        if (manifest)
          await db.updateKnowledgeBaseDocumentState(targetScope, target.id, document.id, {
            retrievalRevision: manifest.retrievalRevision,
            artifactRef,
            lexicalIndexStatus: 'PENDING',
            parsedMetadata: {
              sourceHash: manifest.sourceHash,
              parserName: manifest.parserName,
              parserVersion: manifest.parserVersion,
              parserCapabilities: manifest.parserCapabilities,
              chunkingVersion: manifest.chunkingVersion,
              capabilities: manifest.capabilities,
              limitations: manifest.limitations,
            },
          });
        const embeddingInput = {
          principal: {
            tenantId,
            ownerUserId: targetOwnerUserId,
            actorUserId: actorId,
            knowledgeBaseId: target.id,
            operation: 'INDEX',
          },
          authority: {
            profileId: source.profile._id.toString(),
            fingerprint: source.profile.embeddingFingerprint,
          },
          fileId,
          filename: sourceFile.filename,
          mimeType: sourceFile.type,
          chunkSize: source.sourceKnowledgeBase.chunkSize,
          chunkOverlap: source.sourceKnowledgeBase.chunkOverlap,
        };
        stage = 'EMBEDDING';
        const indexed = manifest
          ? await indexKnowledgeManifest({
              ...embeddingInput,
              processing,
              rag,
              manifest,
              onProgress: async (update) => {
                stage = update.stage;
                if (update.stage === 'EMBEDDING') {
                  embeddingBatchIndex = update.current;
                  embeddingBatchCount = update.total;
                }
              },
            })
          : {
              chunkCount: await rag.embedFile({
                ...embeddingInput,
                stream: await openSourceFile(source.sourceKnowledgeBase, sourceFile, actorId),
              }),
            };
        const readyDocument = await db.updateKnowledgeBaseDocumentState(
          targetScope,
          target.id,
          document.id,
          {
            status: 'READY',
            ...indexed,
            platformCatalogVersion: catalog.version,
            indexedFingerprint: source.profile.embeddingFingerprint,
            indexedAt: new Date(),
            errorCode: null,
            errorMessage: null,
          },
        );
        stagedDocuments[stagedDocuments.length - 1] = readyDocument ?? document;
      }
      stage = 'COMMITTING';
      if (existing) {
        const committed = await mongoose.models.KnowledgeBase.findOneAndUpdate(
          {
            _id: existing._id,
            tenantId,
            scope: 'PLATFORM_MANAGED',
            platformCatalogVersion: existing.platformCatalogVersion,
            status: { $ne: 'DELETING' },
          },
          {
            $set: {
              name: catalog.name,
              description: catalog.description ?? '',
              embeddingProfileId: source.profile._id,
              embeddingFingerprint: source.profile.embeddingFingerprint,
              chunkSize: source.sourceKnowledgeBase.chunkSize,
              chunkOverlap: source.sourceKnowledgeBase.chunkOverlap,
              platformCatalogVersion: catalog.version,
              status: 'READY',
              lastErrorCode: null,
              lastIndexedAt: new Date(),
            },
            $inc: { indexVersion: 1 },
          },
          { new: true, runValidators: true },
        ).lean();
        if (!committed) {
          throw Object.assign(new Error('Platform materialization changed concurrently'), {
            code: 'PLATFORM_KNOWLEDGE_MATERIALIZATION_STALE',
          });
        }
      }
      activeCommitted = Boolean(existing);
      stage = 'COMMITTING';
      if (publishEntitlement) {
        await db.upsertTenantPlatformKnowledgeEntitlement({
          tenantId,
          catalogId: catalog._id,
          catalogVersion: catalog.version,
          provisionedKnowledgeBaseId: target.id,
          status: 'ACTIVE',
          actorId,
          materializationStatus: 'SYNCED',
          materializationTargetVersion: catalog.version,
          materializationErrorCode: null,
          materializationFailedStage: null,
        });
      }
      activeCommitted = true;
      await Promise.allSettled(
        previousDocuments.map((document) =>
          removeProvisionedDocument(tenantId, actorId, target, document),
        ),
      );
      return target.id;
    } catch (error) {
      // A failure publishing health/entitlement after the Active CAS must never
      // delete the revision that has already become authoritative.
      if (!activeCommitted) {
        for (const document of stagedDocuments) {
          await removeProvisionedDocument(tenantId, actorId, target, document).catch(
            () => undefined,
          );
        }
      }
      if (!existing && !activeCommitted) {
        await db.setKnowledgeBaseState(targetScope, target.id, {
          status: 'ERROR',
          lastErrorCode: error?.code ?? 'PLATFORM_KNOWLEDGE_PROVISION_FAILED',
        });
      }
      const failure = new Error('Platform materialization failed', { cause: error });
      failure.code = error?.code ?? 'MATERIALIZATION_FAILED';
      failure.failedStage = stage;
      failure.knowledgeBaseId = target.id;
      failure.documentId = failureDocument?._id?.toString?.() ?? null;
      failure.fileId = failureFile?.file_id ?? failureDocument?.fileId ?? null;
      failure.targetDocumentId = failureTargetDocumentId?.toString?.() ?? null;
      failure.targetFileId = failureTargetFileId;
      failure.embeddingProvider = source.profile.provider ?? null;
      failure.embeddingModel = source.profile.model ?? null;
      failure.batchIndex = embeddingBatchIndex;
      failure.batchCount = embeddingBatchCount;
      failure.downstreamHttpStatus = Number.isInteger(error?.httpStatus) ? error.httpStatus : null;
      failure.providerCode =
        typeof error?.providerCode === 'string' &&
        /^[A-Za-z0-9._:-]{1,120}$/.test(error.providerCode)
          ? error.providerCode
          : null;
      failure.retryAfterSeconds = Number.isFinite(error?.retryAfterSeconds)
        ? Math.min(300, Math.max(0, error.retryAfterSeconds))
        : null;
      throw failure;
    }
  });
}

async function provisionPlatformKnowledgeDependencies({ catalogIds, tenantId, actorId }) {
  const uniqueIds = [...new Set((catalogIds ?? []).map(String))];
  if (uniqueIds.length === 0) return [];
  const catalogs = await runAsSystem(async () =>
    mongoose.models.KnowledgeCatalog.find({
      _id: { $in: uniqueIds },
      status: 'ACTIVE',
    }).lean(),
  );
  if (catalogs.length !== uniqueIds.length) {
    throw Object.assign(new Error('Official knowledge dependency is unavailable'), {
      code: 'PLATFORM_KNOWLEDGE_DEPENDENCY_UNAVAILABLE',
    });
  }
  const provisioned = [];
  for (const catalog of catalogs) {
    provisioned.push(await provisionOne({ catalog, tenantId, actorId }));
  }
  return provisioned;
}

const refreshOperations = new Map();
const embeddingFailureCodes = new Set([
  'AUTH_FAILED',
  'CONFIGURATION_INVALID',
  'CONNECTION_FAILED',
  'CONNECTION_TIMEOUT',
  'DIMENSION_MISMATCH',
  'INVALID_PROVIDER_RESPONSE',
  'MODEL_NOT_FOUND',
  'MODEL_UNAVAILABLE',
  'NETWORK_POLICY_BLOCKED',
  'PROVIDER_HTTP_ERROR',
  'PROVIDER_RESPONSE_TOO_LARGE',
  'PROVIDER_TIMEOUT',
  'QUOTA_EXHAUSTED',
  'TEMPORARY_FAILURE',
]);

const canonicalEmbeddingFailureCodes = new Map([
  ['AUTH_FAILED', 'EMBEDDING_AUTH_FAILED'],
  ['CONFIGURATION_INVALID', 'EMBEDDING_CONFIGURATION_INVALID'],
  ['CONNECTION_FAILED', 'EMBEDDING_PROVIDER_TEMPORARY_FAILURE'],
  ['CONNECTION_TIMEOUT', 'EMBEDDING_PROVIDER_TIMEOUT'],
  ['DIMENSION_MISMATCH', 'EMBEDDING_DIMENSION_MISMATCH'],
  ['MODEL_NOT_FOUND', 'EMBEDDING_MODEL_UNAVAILABLE'],
  ['MODEL_UNAVAILABLE', 'EMBEDDING_MODEL_UNAVAILABLE'],
  ['PROVIDER_TIMEOUT', 'EMBEDDING_PROVIDER_TIMEOUT'],
  ['QUOTA_EXHAUSTED', 'EMBEDDING_QUOTA_EXHAUSTED'],
  ['TEMPORARY_FAILURE', 'EMBEDDING_PROVIDER_TEMPORARY_FAILURE'],
]);

function classifyMaterializationFailure(error) {
  const sourceErrorCode =
    typeof error?.code === 'string' && /^[A-Z0-9_]{1,120}$/.test(error.code)
      ? error.code
      : 'MATERIALIZATION_FAILED';
  const stableErrorCode = canonicalEmbeddingFailureCodes.get(sourceErrorCode) ?? sourceErrorCode;
  let failedStage = 'MATERIALIZATION';
  if (stableErrorCode.startsWith('EMBEDDING_') || embeddingFailureCodes.has(sourceErrorCode)) {
    failedStage = 'EMBEDDING';
  } else if (stableErrorCode.startsWith('KNOWLEDGE_LEXICAL_')) failedStage = 'INDEXING';
  else if (stableErrorCode === 'KNOWLEDGE_VECTOR_WRITE_FAILED') failedStage = 'INDEXING';
  else if (stableErrorCode.includes('SOURCE')) failedStage = 'SOURCE';
  else if (stableErrorCode.includes('STALE')) failedStage = 'COMMITTING';
  if (
    failedStage === 'MATERIALIZATION' &&
    ['SOURCE', 'CHUNKING', 'EMBEDDING', 'INDEXING', 'COMMITTING'].includes(error?.failedStage)
  ) {
    failedStage = error.failedStage;
  }
  return { stableErrorCode, failedStage };
}

function derivePlatformMaterializationStatus(entitlement, catalogVersion) {
  const targetsLatest = entitlement.materializationTargetVersion === catalogVersion;
  if (targetsLatest && entitlement.materializationStatus === 'FAILED') return 'FAILED';
  if (targetsLatest && entitlement.materializationStatus === 'SYNCING') return 'SYNCING';
  if (entitlement.catalogVersion === catalogVersion) return 'SYNCED';
  return 'IDLE';
}

async function markMaterialization(entitlement, catalog, update, expectedTargetVersion) {
  return runAsSystem(async () =>
    mongoose.models.TenantPlatformKnowledgeEntitlement.updateOne(
      {
        _id: entitlement._id,
        tenantId: entitlement.tenantId,
        catalogId: catalog._id,
        status: 'ACTIVE',
        ...(expectedTargetVersion !== undefined && {
          materializationTargetVersion: expectedTargetVersion,
        }),
      },
      { $set: update },
    ),
  );
}

function materializationError(error, catalog, entitlement, failure) {
  const result = new Error('Platform materialization failed', {
    ...(error instanceof Error && { cause: error }),
  });
  return Object.assign(result, {
    sourceKnowledgeBaseId: catalog.platformKnowledgeBaseId.toString(),
    catalogId: catalog._id.toString(),
    targetTenantId: entitlement.tenantId.toString(),
    sourceVersion: catalog.version,
    sourceRevision: String(catalog.version),
    materializationRevision: `${entitlement.tenantId}:${catalog._id}:v${catalog.version}`,
    stableErrorCode: failure.stableErrorCode,
    failedStage: failure.failedStage,
    knowledgeBaseId: error?.knowledgeBaseId ?? null,
    documentId: error?.documentId ?? null,
    fileId: error?.fileId ?? null,
    targetDocumentId: error?.targetDocumentId ?? null,
    targetFileId: error?.targetFileId ?? null,
    embeddingProvider: error?.embeddingProvider ?? null,
    embeddingModel: error?.embeddingModel ?? null,
    batchIndex: error?.batchIndex ?? null,
    batchCount: error?.batchCount ?? null,
    downstreamHttpStatus: error?.downstreamHttpStatus ?? null,
    providerCode: error?.providerCode ?? null,
    retryAfterSeconds: error?.retryAfterSeconds ?? null,
  });
}

function logMaterializationFailure(error, principalTenantId) {
  logger.error('[platform-knowledge] Tenant materialization refresh failed', {
    event: 'PLATFORM_MATERIALIZATION_FAILED',
    origin: 'PLATFORM_TENANT_MATERIALIZATION',
    principalTenantId,
    materializationExecutionId: error.materializationExecutionId,
    sourceKnowledgeBaseId: error.sourceKnowledgeBaseId,
    catalogId: error.catalogId,
    targetTenantId: error.targetTenantId,
    sourceVersion: error.sourceVersion,
    sourceRevision: error.sourceRevision,
    materializationRevision: error.materializationRevision,
    failedStage: error.failedStage,
    stableErrorCode: error.stableErrorCode,
    knowledgeBaseId: error.knowledgeBaseId,
    documentId: error.documentId,
    fileId: error.fileId,
    targetDocumentId: error.targetDocumentId,
    targetFileId: error.targetFileId,
    embeddingProvider: error.embeddingProvider,
    embeddingModel: error.embeddingModel,
    batchIndex: error.batchIndex,
    batchCount: error.batchCount,
    downstreamHttpStatus: error.downstreamHttpStatus,
    providerCode: error.providerCode,
    retryAfterSeconds: error.retryAfterSeconds,
  });
}

function refreshEntitlement(catalog, entitlement) {
  const principalTenantId = tenantStorage.getStore()?.tenantId;
  const key = `${entitlement.tenantId}:${catalog._id}`;
  const existing = refreshOperations.get(key);
  if (existing) {
    // Identical triggers share one writer. Only a genuinely newer catalog
    // version schedules another pass after the current materialization.
    existing.requestedVersion = Math.max(existing.requestedVersion, catalog.version);
    return existing.promise;
  }
  const state = { requestedVersion: catalog.version, promise: null };
  state.promise = (async () => {
    let result;
    while (true) {
      const materializationExecutionId = uuidv4();
      const currentCatalog = await runAsSystem(async () =>
        mongoose.models.KnowledgeCatalog.findOne({
          _id: catalog._id,
          status: 'ACTIVE',
        }).lean(),
      );
      if (!currentCatalog) return result;
      const startedAt = new Date();
      await markMaterialization(entitlement, currentCatalog, {
        materializationStatus: 'SYNCING',
        materializationTargetVersion: currentCatalog.version,
        materializationErrorCode: null,
        materializationFailedStage: null,
        materializationStartedAt: startedAt,
        materializationCompletedAt: null,
      });
      try {
        result = await provisionOne({
          catalog: currentCatalog,
          tenantId: entitlement.tenantId,
          actorId: entitlement.updatedBy.toString(),
          publishEntitlement: false,
        });
      } catch (error) {
        const failure = classifyMaterializationFailure(error);
        await markMaterialization(
          entitlement,
          currentCatalog,
          {
            materializationStatus: 'FAILED',
            materializationTargetVersion: currentCatalog.version,
            materializationErrorCode: failure.stableErrorCode,
            materializationFailedStage: failure.failedStage,
            materializationCompletedAt: new Date(),
          },
          currentCatalog.version,
        ).catch(() =>
          logger.warn('[platform-knowledge] Materialization health persistence deferred', {
            sourceKnowledgeBaseId: currentCatalog.platformKnowledgeBaseId.toString(),
            catalogId: currentCatalog._id.toString(),
            targetTenantId: entitlement.tenantId.toString(),
            sourceVersion: currentCatalog.version,
            sourceRevision: String(currentCatalog.version),
            materializationRevision: `${entitlement.tenantId}:${currentCatalog._id}:v${currentCatalog.version}`,
            failedStage: failure.failedStage,
            stableErrorCode: 'MATERIALIZATION_HEALTH_PERSIST_FAILED',
          }),
        );
        const classifiedError = materializationError(error, currentCatalog, entitlement, failure);
        classifiedError.materializationExecutionId = materializationExecutionId;
        const latestCatalog = await runAsSystem(async () =>
          mongoose.models.KnowledgeCatalog.findOne({
            _id: catalog._id,
            status: 'ACTIVE',
          }).lean(),
        );
        const latestVersion = Math.max(
          state.requestedVersion,
          latestCatalog?.version ?? currentCatalog.version,
        );
        if (latestVersion > currentCatalog.version) {
          state.requestedVersion = latestVersion;
          logMaterializationFailure(classifiedError, principalTenantId);
          continue;
        }
        throw classifiedError;
      }
      await markMaterialization(
        entitlement,
        currentCatalog,
        {
          catalogVersion: currentCatalog.version,
          provisionedKnowledgeBaseId: result,
          materializationStatus: 'SYNCED',
          materializationTargetVersion: currentCatalog.version,
          materializationErrorCode: null,
          materializationFailedStage: null,
          materializationCompletedAt: new Date(),
          updatedBy: entitlement.updatedBy,
        },
        currentCatalog.version,
      );
      if (state.requestedVersion <= currentCatalog.version) return result;
    }
  })()
    .catch((error) => {
      const failure = classifyMaterializationFailure(error);
      const classifiedError = error?.materializationRevision
        ? error
        : materializationError(error, catalog, entitlement, failure);
      logMaterializationFailure(classifiedError, principalTenantId);
      throw classifiedError;
    })
    .finally(() => refreshOperations.delete(key));
  refreshOperations.set(key, state);
  return state.promise;
}

async function refreshPlatformKnowledgeCatalog({ catalogId, force = false, targetTenantId }) {
  const catalog = await runAsSystem(async () =>
    mongoose.models.KnowledgeCatalog.findOne({ _id: catalogId, status: 'ACTIVE' }).lean(),
  );
  if (!catalog) return [];
  const entitlements = await runAsSystem(async () =>
    mongoose.models.TenantPlatformKnowledgeEntitlement.find({
      catalogId: catalog._id,
      status: 'ACTIVE',
      ...(targetTenantId && { tenantId: targetTenantId }),
    }).lean(),
  );
  return Promise.all(
    entitlements.map((entitlement) => {
      const attemptedCurrentVersion =
        entitlement.materializationTargetVersion === catalog.version &&
        entitlement.materializationStatus === 'FAILED';
      const failedCurrentVersion =
        entitlement.materializationTargetVersion === catalog.version &&
        entitlement.materializationStatus === 'FAILED';
      const alreadyCurrent =
        entitlement.catalogVersion === catalog.version &&
        !failedCurrentVersion &&
        entitlement.materializationStatus !== 'SYNCING';
      if (alreadyCurrent || (!force && attemptedCurrentVersion)) {
        return entitlement.provisionedKnowledgeBaseId?.toString() ?? null;
      }
      return refreshEntitlement(catalog, entitlement);
    }),
  );
}

async function setPlatformKnowledgeDependenciesStatus({
  catalogIds,
  agentCatalogId,
  tenantId,
  actorId,
  status,
}) {
  if (!catalogIds?.length) return;
  let effectiveCatalogIds = catalogIds;
  if (status === 'DISABLED') {
    effectiveCatalogIds = await runAsSystem(async () => {
      const dependentAgentCatalogs = await mongoose.models.AgentCatalog.find({
        _id: { $ne: agentCatalogId },
        status: 'ACTIVE',
        platformKnowledgeCatalogIds: { $in: catalogIds },
      })
        .select('_id platformKnowledgeCatalogIds')
        .lean();
      if (dependentAgentCatalogs.length === 0) return catalogIds;
      const activeAgentCatalogIds = dependentAgentCatalogs.map(({ _id }) => _id);
      const activeTenantEntitlements = await mongoose.models.TenantAgentEntitlement.find({
        tenantId,
        catalogId: { $in: activeAgentCatalogIds },
        status: 'ACTIVE',
      })
        .select('catalogId')
        .lean();
      const activeSet = new Set(
        activeTenantEntitlements.map(({ catalogId }) => catalogId.toString()),
      );
      const retainedKnowledgeIds = new Set(
        dependentAgentCatalogs
          .filter(({ _id }) => activeSet.has(_id.toString()))
          .flatMap(({ platformKnowledgeCatalogIds }) =>
            (platformKnowledgeCatalogIds ?? []).map((id) => id.toString()),
          ),
      );
      return catalogIds.filter((id) => !retainedKnowledgeIds.has(id.toString()));
    });
  }
  if (effectiveCatalogIds.length === 0) return;
  await tenantStorage.run({ tenantId, userId: actorId }, async () => {
    await db.setTenantPlatformKnowledgeEntitlementsStatus({
      tenantId,
      catalogIds: effectiveCatalogIds,
      status,
      actorId,
    });
  });
}

module.exports = {
  derivePlatformMaterializationStatus,
  provisionPlatformKnowledgeDependencies,
  refreshPlatformKnowledgeCatalog,
  setPlatformKnowledgeDependenciesStatus,
};
