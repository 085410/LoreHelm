import { MeiliSearch } from 'meilisearch';
import type { KnowledgeManifest } from './manifest';
import { digestKnowledge } from './manifest';

export const KNOWLEDGE_INDEXES = {
  documents: 'lorehelm_kb_documents_v1',
  chunks: 'lorehelm_kb_chunks_v1',
} as const;

export type KnowledgeLexicalScope = {
  tenantId: string;
  documents: Array<{
    knowledgeBaseId: string;
    documentId: string;
    retrievalRevision: string;
  }>;
};

export type KnowledgeLexicalHit = {
  id: string;
  tenantId: string;
  knowledgeBaseId: string;
  documentId: string;
  retrievalRevision: string;
  title?: string;
  rawText?: string;
};

export class KnowledgeLexicalError extends Error {
  constructor(
    public readonly code: 'KNOWLEDGE_LEXICAL_TASK_FAILED' | 'KNOWLEDGE_LEXICAL_INDEX_INVALID',
    public readonly taskUid?: number,
    public readonly taskStatus?: string,
    public readonly meiliCode?: string,
  ) {
    super(code);
    this.name = 'KnowledgeLexicalError';
  }
}

export function knowledgeLexicalFilter(scope: KnowledgeLexicalScope): string | null {
  if (!scope.tenantId || scope.documents.length === 0) return null;
  const quote = (value: string) => JSON.stringify(value);
  if (
    scope.documents.some((doc) => !doc.knowledgeBaseId || !doc.documentId || !doc.retrievalRevision)
  ) {
    throw new Error('KNOWLEDGE_LEXICAL_SCOPE_INVALID');
  }
  return `tenantId = ${quote(scope.tenantId)} AND (${scope.documents
    .map(
      (doc) =>
        `(knowledgeBaseId = ${quote(doc.knowledgeBaseId)} AND documentId = ${quote(doc.documentId)} AND retrievalRevision = ${quote(doc.retrievalRevision)})`,
    )
    .join(' OR ')})`;
}

export type KnowledgeLexicalClient = {
  initialize(): Promise<void>;
  check(): Promise<boolean>;
  index(manifest: KnowledgeManifest): Promise<void>;
  remove(scope: KnowledgeLexicalScope): Promise<void>;
  removeRevision(scope: KnowledgeLexicalScope): Promise<void>;
  search(
    scope: KnowledgeLexicalScope,
    query: string,
    signal?: AbortSignal,
  ): Promise<{
    documents: KnowledgeLexicalHit[];
    chunks: KnowledgeLexicalHit[];
  }>;
};

export function createKnowledgeLexicalClient(client?: MeiliSearch): KnowledgeLexicalClient {
  const getClient = () => {
    if (client) return client;
    if (!process.env.MEILI_HOST || !process.env.MEILI_MASTER_KEY) {
      throw new Error('KNOWLEDGE_LEXICAL_NOT_CONFIGURED');
    }
    client = new MeiliSearch({
      host: process.env.MEILI_HOST,
      apiKey: process.env.MEILI_MASTER_KEY,
      timeout: 10000,
    });
    return client;
  };
  const wait = async (task: { taskUid: number }) => {
    const completed = await getClient().waitForTask(task.taskUid, {
      timeOutMs: 15000,
      intervalMs: 100,
    });
    if (completed.status !== 'succeeded') {
      throw new KnowledgeLexicalError(
        'KNOWLEDGE_LEXICAL_TASK_FAILED',
        task.taskUid,
        completed.status,
        completed.error?.code,
      );
    }
  };
  const identifiers = (manifest: KnowledgeManifest) => [
    ...new Set(manifest.text.match(/\b[A-Z][A-Z0-9/ -]{1,16}\s*\d{2,6}\s*[-—]\s*\d{4}\b/g) ?? []),
  ];
  const indexDocumentMetadata = async (manifest: KnowledgeManifest) => {
    await wait(
      await getClient()
        .index(KNOWLEDGE_INDEXES.documents)
        .addDocuments(
          [
            {
              id: digestKnowledge(manifest.chunks[0].id + ':'),
              tenantId: manifest.tenantId,
              knowledgeBaseId: manifest.knowledgeBaseId,
              documentId: manifest.documentId,
              retrievalRevision: manifest.retrievalRevision,
              title: manifest.title,
              identifiers: identifiers(manifest),
              sectionTitles: manifest.blocks
                .filter((block) => block.kind === 'heading')
                .map((block) => block.text),
            },
          ],
          { primaryKey: 'id' },
        ),
    );
  };
  const searchDocumentMetadata = async (
    scope: KnowledgeLexicalScope,
    filter: string,
    query: string,
    signal?: AbortSignal,
  ) => {
    const documents = new Map<string, KnowledgeLexicalHit>();
    while (documents.size < 4) {
      signal?.throwIfAborted();
      const limit = 4 - documents.size;
      const response = await getClient()
        .index(KNOWLEDGE_INDEXES.documents)
        .search<KnowledgeLexicalHit>(
          query,
          {
            filter:
              filter +
              [...documents.keys()]
                .map((id) => ` AND documentId != ${JSON.stringify(id)}`)
                .join(''),
            attributesToRetrieve: [
              'id',
              'tenantId',
              'knowledgeBaseId',
              'documentId',
              'retrievalRevision',
              'title',
            ],
            limit,
          },
          signal ? { signal } : undefined,
        );
      const previousCount = documents.size;
      for (const hit of response.hits) {
        if (
          hit.tenantId !== scope.tenantId ||
          !scope.documents.some(
            (doc) =>
              doc.knowledgeBaseId === hit.knowledgeBaseId &&
              doc.documentId === hit.documentId &&
              doc.retrievalRevision === hit.retrievalRevision,
          )
        )
          continue;
        const { id, tenantId, knowledgeBaseId, documentId, retrievalRevision, title } = hit;
        documents.set(documentId, {
          id,
          tenantId,
          knowledgeBaseId,
          documentId,
          retrievalRevision,
          title,
        });
      }
      if (documents.size === previousCount || response.hits.length < limit) break;
    }
    return [...documents.values()];
  };
  let initialization: Promise<void> | undefined;
  const initializeIndexes = async () => {
    for (const [kind, uid] of Object.entries(KNOWLEDGE_INDEXES)) {
      try {
        await wait(await getClient().createIndex(uid, { primaryKey: 'id' }));
      } catch (error) {
        if (
          !(error instanceof KnowledgeLexicalError) ||
          error.meiliCode !== 'index_already_exists'
        ) {
          throw error;
        }
        const index = await getClient().getIndex(uid);
        if (index.primaryKey === null) {
          await wait(await getClient().updateIndex(uid, { primaryKey: 'id' }));
        } else if (index.primaryKey !== 'id') {
          throw new KnowledgeLexicalError('KNOWLEDGE_LEXICAL_INDEX_INVALID');
        }
      }
      await wait(
        await getClient()
          .index(uid)
          .updateSettings({
            searchableAttributes:
              kind === 'documents'
                ? ['title', 'identifiers', 'sectionTitles']
                : ['identifiers', 'rawText', 'sectionPath', 'tableCaption', 'title'],
            filterableAttributes: [
              'tenantId',
              'knowledgeBaseId',
              'documentId',
              'retrievalRevision',
            ],
            // Knowledge codes and years must not be silently typo-corrected.
            // Semantic recall handles paraphrases; this affects no chat index.
            typoTolerance: { enabled: false, disableOnAttributes: ['identifiers'] },
          }),
      );
    }
  };
  const ensureInitialized = () => {
    initialization ??= initializeIndexes().catch((error) => {
      initialization = undefined;
      throw error;
    });
    return initialization;
  };
  return {
    initialize: ensureInitialized,
    async check() {
      for (const uid of Object.values(KNOWLEDGE_INDEXES)) {
        const index = await getClient().getIndex(uid);
        if (index.primaryKey !== 'id') return false;
        const settings = await getClient().index(uid).getSettings();
        const filters = settings.filterableAttributes ?? [];
        if (
          !['tenantId', 'knowledgeBaseId', 'documentId', 'retrievalRevision'].every((key) =>
            filters.includes(key),
          )
        )
          return false;
      }
      return true;
    },
    async index(manifest) {
      await ensureInitialized();
      const locator = {
        tenantId: manifest.tenantId,
        knowledgeBaseId: manifest.knowledgeBaseId,
        documentId: manifest.documentId,
        retrievalRevision: manifest.retrievalRevision,
        title: manifest.title,
      };
      await wait(
        await getClient()
          .index(KNOWLEDGE_INDEXES.chunks)
          .addDocuments(
            manifest.chunks.map((chunk) => ({
              ...locator,
              id: chunk.id,
              rawText: chunk.rawText,
              sectionPath: chunk.sectionPath,
              sourceType: chunk.sourceType ?? 'TEXT',
              tableId: chunk.tableId,
              tableCaption: chunk.tableCaption,
              pageStart: chunk.pageStart ?? chunk.page,
              pageEnd: chunk.pageEnd ?? chunk.page,
              identifiers: identifiers(manifest),
            })),
            { primaryKey: 'id' },
          ),
      );
      await indexDocumentMetadata(manifest);
    },
    async remove(scope) {
      if (!knowledgeLexicalFilter(scope)) return;
      await ensureInitialized();
      // Cleanup includes obsolete document revisions.
      const filter = `tenantId = ${JSON.stringify(scope.tenantId)} AND (${scope.documents
        .map(
          (doc) =>
            `(knowledgeBaseId = ${JSON.stringify(doc.knowledgeBaseId)} AND documentId = ${JSON.stringify(doc.documentId)})`,
        )
        .join(' OR ')})`;
      for (const uid of Object.values(KNOWLEDGE_INDEXES)) {
        try {
          await wait(await getClient().index(uid).deleteDocuments({ filter }));
        } catch (error) {
          if (!(error instanceof KnowledgeLexicalError && error.meiliCode === 'index_not_found'))
            throw error;
        }
      }
    },
    async removeRevision(scope) {
      const filter = knowledgeLexicalFilter(scope);
      if (!filter) return;
      await ensureInitialized();
      for (const uid of Object.values(KNOWLEDGE_INDEXES)) {
        try {
          await wait(await getClient().index(uid).deleteDocuments({ filter }));
        } catch (error) {
          if (!(error instanceof KnowledgeLexicalError && error.meiliCode === 'index_not_found'))
            throw error;
        }
      }
    },
    async search(scope, query, signal) {
      signal?.throwIfAborted();
      const filter = knowledgeLexicalFilter(scope);
      if (!filter || !query.trim()) return { documents: [], chunks: [] };
      await ensureInitialized();
      signal?.throwIfAborted();
      const [documents, chunks] = await Promise.all([
        searchDocumentMetadata(scope, filter, query, signal),
        getClient()
          .index(KNOWLEDGE_INDEXES.chunks)
          .search<KnowledgeLexicalHit>(
            query,
            { filter, limit: 20 },
            signal ? { signal } : undefined,
          ),
      ]);
      return {
        documents,
        chunks: chunks.hits,
      };
    },
  };
}
