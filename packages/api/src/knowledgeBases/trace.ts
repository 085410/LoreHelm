import type { KnowledgeBaseDTO, KnowledgeBaseDocumentDTO } from '@lorehelm/data-schemas';

export function indexingLogContext(
  principal: { tenantId: string; ownerUserId: string },
  knowledgeBase: KnowledgeBaseDTO,
  document: KnowledgeBaseDocumentDTO,
) {
  let origin = 'USER_DOCUMENT_INDEX';
  if (knowledgeBase.platformCatalogId) origin = 'PLATFORM_TENANT_MATERIALIZATION';
  else if (knowledgeBase.scope === 'PLATFORM_MANAGED') origin = 'PLATFORM_SOURCE_INDEX';
  return {
    tenantId: principal.tenantId,
    executionUserId: principal.ownerUserId,
    knowledgeBaseId: knowledgeBase.id,
    documentId: document.id,
    fileId: document.fileId,
    indexingRunId: document.indexingRunId,
    revision: document.pendingRevision ?? document.indexingRunId,
    scope: knowledgeBase.scope,
    origin,
    stage: document.indexingProgress?.stage ?? 'PENDING',
    configurationFingerprint: document.indexingConfigurationFingerprint,
    enhancedParsing: knowledgeBase.processingSettings?.enhancedParsing === true,
  };
}
