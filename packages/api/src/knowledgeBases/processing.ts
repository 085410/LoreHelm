import type { Readable } from 'node:stream';
import { logger } from '@lorehelm/data-schemas';
import type {
  KnowledgeBaseRagClient,
  KnowledgeBaseRagPrincipal,
  KnowledgeBaseEmbeddingAuthority,
} from './rag';
import type { KnowledgeArtifactStore } from './artifacts';
import type { KnowledgeLexicalClient } from './lexical';
import type { KnowledgeManifest } from './manifest';
import type { KnowledgeProgressReporter } from './progress';
import {
  parseStructuredKnowledge,
  resolveDocumentParserPolicy,
} from '~/files/documents/structured';
import { readKnowledgeBuffer } from './artifacts';
import { createKnowledgeManifest } from './manifest';

export type KnowledgeProcessing = {
  artifacts: KnowledgeArtifactStore;
  lexical: KnowledgeLexicalClient;
};

export async function prepareKnowledgeDocument(input: {
  processing: KnowledgeProcessing;
  rag: KnowledgeBaseRagClient;
  principal: KnowledgeBaseRagPrincipal;
  authority: KnowledgeBaseEmbeddingAuthority;
  knowledgeBaseId: string;
  documentId: string;
  filename: string;
  stream: Readable;
  chunkSize: number;
  chunkOverlap: number;
  enhancedParsing: boolean;
  indexingRunId?: string;
  logContext?: Record<string, unknown>;
  onProgress?: KnowledgeProgressReporter;
}): Promise<{ manifest: KnowledgeManifest; artifactRef: string }> {
  const buffer = await readKnowledgeBuffer(input.stream, 15 * 1024 * 1024);
  await input.onProgress?.({ stage: 'PARSING' });
  const parsePdf = input.rag.parsePdf;
  const parserPolicy = resolveDocumentParserPolicy({
    filename: input.filename,
    enhancedParsing: input.enhancedParsing,
  });
  const parsed = await parseStructuredKnowledge(buffer, input.filename, {
    onFastPdfEvent: (event, details) => {
      logger.info(`[document-parser] ${event}`, {
        ...input.logContext,
        tenantId: input.principal.tenantId,
        knowledgeBaseId: input.knowledgeBaseId,
        documentId: input.documentId,
        indexingRunId: input.indexingRunId,
        revision: input.indexingRunId,
        enhancedParsing: input.enhancedParsing,
        event,
        stage: 'PARSING',
        ...details,
        ...(event === 'FAST_PDF_PARSE_FAILED' && { failedStage: 'PARSING' }),
      });
    },
    ...(parsePdf &&
      parserPolicy.mode === 'ENHANCED' && {
        parseStructuredPdf: ({ buffer: pdf, filename }) => {
          logger.info('[document-parser] INDEX_PARSE_WORKER_STARTED', {
            ...input.logContext,
            event: 'INDEX_PARSE_WORKER_STARTED',
            indexingRunId: input.indexingRunId,
            documentId: input.documentId,
            stage: 'PARSING',
            enhancedParsing: true,
          });
          return parsePdf({
            principal: input.principal,
            authority: input.authority,
            filename,
            buffer: pdf,
            documentId: input.documentId,
            indexingRunId: input.indexingRunId ?? input.documentId,
            revision: input.indexingRunId ?? input.documentId,
          });
        },
        onStructuredFallback: (error: unknown) => {
          let rawCode = '';
          if (typeof (error as { code?: unknown })?.code === 'string') {
            rawCode = (error as { code: string }).code;
          } else if (error instanceof Error) {
            rawCode = error.message;
          }
          const stableErrorCode = /^[A-Z0-9_]{1,120}$/.test(rawCode)
            ? rawCode
            : 'ENHANCED_PARSER_FAILED';
          logger.warn('[document-parser] ENHANCED_PARSE_FAILED_FALLBACK_STARTED', {
            ...input.logContext,
            event: 'ENHANCED_PARSE_FAILED_FALLBACK_STARTED',
            stage: 'PARSING',
            tenantId: input.principal.tenantId,
            knowledgeBaseId: input.knowledgeBaseId,
            documentId: input.documentId,
            indexingRunId: input.indexingRunId,
            stableErrorCode,
            fallbackParser: 'pdfjs',
            fallbackStatus: 'SELECTED',
          });
        },
      }),
  });
  if (
    parsed.parserName === 'pdfjs' &&
    parsed.limitations.includes('PDF_STRUCTURED_PARSER_FAILED')
  ) {
    logger.info('[document-parser] FAST_PDF_FALLBACK_COMPLETED', {
      ...input.logContext,
      event: 'FAST_PDF_FALLBACK_COMPLETED',
      tenantId: input.principal.tenantId,
      knowledgeBaseId: input.knowledgeBaseId,
      documentId: input.documentId,
      indexingRunId: input.indexingRunId,
      stage: 'PARSING',
      fallbackParser: 'pdfjs',
      fallbackStatus: 'COMPLETED',
    });
  }
  await input.onProgress?.({ stage: 'CHUNKING' });
  const manifest = await createKnowledgeManifest(parsed, {
    tenantId: input.principal.tenantId,
    knowledgeBaseId: input.knowledgeBaseId,
    documentId: input.documentId,
    chunkSize: input.chunkSize,
    chunkOverlap: input.chunkOverlap,
    revisionSeed: input.indexingRunId,
  });
  await input.onProgress?.({
    stage: 'CHUNKING',
    current: manifest.chunks.length,
    total: manifest.chunks.length,
  });
  const artifactRef = await input.processing.artifacts.save(manifest);
  return { manifest, artifactRef };
}

export async function indexKnowledgeManifest(input: {
  processing: KnowledgeProcessing;
  rag: KnowledgeBaseRagClient;
  principal: KnowledgeBaseRagPrincipal;
  authority: KnowledgeBaseEmbeddingAuthority;
  fileId: string;
  manifest: KnowledgeManifest;
  onProgress?: KnowledgeProgressReporter;
}): Promise<{ chunkCount: number; lexicalIndexStatus: 'READY' | 'ERROR' }> {
  if (!input.rag.embedManifest) throw new Error('KNOWLEDGE_MANIFEST_RUNTIME_REQUIRED');
  // Persist the phase before entering the provider client. This guarantees a
  // synchronous provider/configuration failure is classified as EMBEDDING even
  // when no batch-level callback can be emitted.
  await input.onProgress?.({ stage: 'EMBEDDING' });
  const chunkCount = await input.rag.embedManifest(input);
  await input.onProgress?.({ stage: 'INDEXING' });
  await input.processing.lexical.index(input.manifest);
  return { chunkCount, lexicalIndexStatus: 'READY' };
}
