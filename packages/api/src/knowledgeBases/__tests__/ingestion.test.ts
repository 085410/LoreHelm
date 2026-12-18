import { Readable } from 'node:stream';
import { createServer } from 'node:net';
import express from 'express';
import type { Response } from 'express';
import mongoose, { Types } from 'mongoose';
import { MeiliSearch, Index } from 'meilisearch';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createMethods, createModels, tenantStorage } from '@lorehelm/data-schemas';
import type { EmbeddingProfileDTO, IMongoFile } from '@lorehelm/data-schemas';
import type { KnowledgeBaseRuntimeRequest } from '../service';
import type { KnowledgeManifest } from '../manifest';
import { createKnowledgeBaseService } from '../service';
import { createKnowledgeBaseHandlers } from '../handlers';
import { createKnowledgeBaseRagClient } from '../rag';
import { createKnowledgeLexicalClient } from '../lexical';
import { retrieveKnowledge } from '../retrieval';
import { createKnowledgeBaseSchema, updateKnowledgeBaseSchema } from '../validation';

jest.setTimeout(15000);
const ownerUserId = new Types.ObjectId().toString();
const tenantId = 'rag-refactor-fixture-only';
const scope = { tenantId, ownerUserId, scope: 'PERSONAL' as const };
const now = new Date();
const profile: EmbeddingProfileDTO = {
  id: new Types.ObjectId().toString(),
  scope: 'PERSONAL',
  name: 'Fixture',
  provider: 'OPENAI_COMPATIBLE',
  baseUrl: 'https://fixture.invalid',
  model: 'fixture',
  dimensions: 3,
  configVersion: 1,
  embeddingFingerprint: 'a'.repeat(64),
  status: 'READY',
  hasCredential: true,
  lastTestedAt: now,
  createdAt: now,
  updatedAt: now,
};
const inTenant = <T>(operation: () => Promise<T>) =>
  tenantStorage.run({ tenantId, userId: ownerUserId }, operation);
createModels(mongoose);
const db = createMethods(mongoose);
let mongo: MongoMemoryServer;
let port: number;

beforeAll(async () => {
  mongo = await MongoMemoryServer.create({ binary: { version: '8.2.1' } });
  port = mongo.instanceInfo!.port;
  await mongoose.connect(mongo.getUri(), { autoIndex: false });
});
afterAll(async () => {
  await mongoose.disconnect();
  await mongo?.stop();
  if (!port) return;
  await new Promise<void>((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => server.close(() => resolve()));
  });
});
afterEach(() => jest.restoreAllMocks());

function mockLexicalInitialization() {
  const task = {
    taskUid: 1,
    indexUid: 'fixture',
    status: 'enqueued' as const,
    type: 'indexCreation' as const,
    enqueuedAt: new Date(),
  };
  jest.spyOn(MeiliSearch.prototype, 'createIndex').mockResolvedValue(task);
  jest.spyOn(Index.prototype, 'updateSettings').mockResolvedValue(task);
  jest.spyOn(MeiliSearch.prototype, 'waitForTask').mockResolvedValue({
    uid: 1,
    indexUid: 'fixture',
    status: 'succeeded',
    type: 'indexCreation',
    enqueuedAt: new Date(),
    startedAt: new Date(),
    finishedAt: new Date(),
    canceledBy: 0,
    details: {},
    error: null,
    duration: 'PT0S',
  });
}

describe('Summary removal', () => {
  test('upload and reindex commit vectors, keyword metadata and tables without any summary LLM', async () => {
    const base = await inTenant(() =>
      db.createKnowledgeBase(scope, {
        name: 'Fixture KB',
        embeddingProfileId: profile.id,
        embeddingFingerprint: profile.embeddingFingerprint,
        chunkSize: 1000,
        chunkOverlap: 100,
        processingSettings: {
          enhancedParsing: true,
          enhancedRetrieval: true,
          knowledgeTokenLimit: 12000,
        },
      }),
    );
    await mongoose.connection.collection('knowledgebases').updateOne(
      { _id: new Types.ObjectId(base.id) },
      {
        $set: {
          'processingSettings.autoSummary': true,
          'processingSettings.summaryEndpoint': 'retired',
          'processingSettings.summaryModel': 'retired',
        },
      },
    );
    const file = {
      file_id: 'fixture-file',
      user: new Types.ObjectId(ownerUserId),
      tenantId,
      context: 'knowledge_base',
      filename: 'fixture.pdf',
      type: 'application/pdf',
      bytes: 32,
    } as IMongoFile;
    const request = Object.assign(Object.create(express.request) as KnowledgeBaseRuntimeRequest, {
      user: { id: ownerUserId, tenantId },
      file: { originalname: file.filename, mimetype: file.type },
    });
    const rag = createKnowledgeBaseRagClient();
    const parse = jest.spyOn(rag, 'parsePdf').mockResolvedValue({
      title: 'Fixture title',
      sourceHash: 'fixture-source',
      parserName: 'docling',
      parserVersion: 'fixture-v1',
      capabilities: ['tables'],
      limitations: [],
      text: 'Widget limits\nXZ17 9 kg',
      blocks: [
        {
          id: 'table',
          kind: 'table',
          text: 'XZ17 9 kg',
          tableId: 'table',
          caption: 'Widget limits',
          sectionId: 'limits',
          sectionPath: ['Limits'],
          page: 1,
          start: 0,
          end: 9,
          headerRows: 1,
          rows: [
            ['Item', 'Limit', 'Unit'],
            ['XZ17', '9', 'kg'],
          ],
        },
      ],
    });
    const embed = jest
      .spyOn(rag, 'embedManifest')
      .mockImplementation(async ({ manifest }) => manifest.chunks.length);
    jest.spyOn(rag, 'deleteFile').mockResolvedValue();
    const keywordIndex = jest.fn(async (_manifest: KnowledgeManifest) => undefined);
    const manifests = new Map<string, KnowledgeManifest>();
    const processing = {
      artifacts: {
        save: async (manifest: KnowledgeManifest) => {
          manifests.set(manifest.retrievalRevision, manifest);
          return manifest.retrievalRevision;
        },
        read: async (ref: string) => manifests.get(ref)!,
        remove: async (ref: string) => {
          manifests.delete(ref);
        },
      },
      lexical: {
        initialize: async () => undefined,
        check: async () => true,
        index: keywordIndex,
        remove: async () => undefined,
        removeRevision: async () => undefined,
        search: async () => ({ documents: [], chunks: [] }),
      },
    };
    const summaryLLM = jest.fn(() => {
      throw new Error('Summary model must never be invoked');
    });
    const dependencies = {
      ...db,
      rag,
      processing,
      resolveSummaryModel: summaryLLM,
      getEmbeddingProfile: async () => profile,
      listEmbeddingProfiles: async () => [profile],
      persistUploadedFile: async () => file,
      openStoredFile: async () => Readable.from(Buffer.from('fixture PDF boundary')),
      findFileByIdForTenant: async () => file,
      getFilesForTenant: async () => [file],
      updateFileForTenant: async () => file,
      deleteStoredFile: async () => undefined,
      findTenantUser: async () => null,
    };
    const service = createKnowledgeBaseService(dependencies);
    const awaitReady = async (id: string) => {
      for (let attempt = 0; attempt < 150; attempt++) {
        const doc = await inTenant(() => db.getKnowledgeBaseDocument(scope, base.id, id));
        const currentBase = await inTenant(() => db.getKnowledgeBase(scope, base.id));
        if (doc?.indexingStatus === 'ERROR') throw new Error(doc.errorCode ?? 'Indexing failed');
        if (
          doc?.indexingStatus === 'READY' &&
          currentBase?.lastIndexedAt &&
          doc.indexedAt &&
          currentBase.lastIndexedAt >= doc.indexedAt
        )
          return doc;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      throw new Error('Fixture indexing did not finish');
    };
    const uploaded = await inTenant(() => service.uploadDocument(scope, base.id, request));
    const first = await awaitReady(uploaded.id);
    expect(first.status).toBe('READY');
    expect(first).not.toHaveProperty('summary');
    expect(summaryLLM).not.toHaveBeenCalled();
    const legacySummary = { text: 'RETIRED_SUMMARY_SENTINEL', status: 'READY', revision: 'old' };
    await mongoose.connection
      .collection('knowledgebasedocuments')
      .updateOne({ _id: new Types.ObjectId(first.id) }, { $set: { summary: legacySummary } });
    const records = await inTenant(() => service.listDocuments(scope, base.id));
    expect(records[0]).not.toHaveProperty('summary');
    expect(
      (await inTenant(() => service.getKnowledgeBase(scope, base.id))).processingSettings,
    ).not.toHaveProperty('autoSummary');
    await inTenant(() => service.reindexDocument(scope, base.id, first.id, request));
    const second = await awaitReady(first.id);
    expect(second.retrievalRevision).not.toBe(first.retrievalRevision);
    expect(parse).toHaveBeenCalledTimes(2);
    expect(embed).toHaveBeenCalledTimes(2);
    expect(keywordIndex).toHaveBeenCalledTimes(2);
    expect(summaryLLM).not.toHaveBeenCalled();
    expect(JSON.stringify(keywordIndex.mock.calls)).not.toContain('RETIRED_SUMMARY_SENTINEL');
    const stored = await mongoose.connection
      .collection('knowledgebasedocuments')
      .findOne({ _id: new Types.ObjectId(first.id) });
    expect(stored?.summary).toEqual(legacySummary);

    const manifest = manifests.get(second.artifactRef!)!;
    const ragSearch = jest.spyOn(rag, 'search').mockResolvedValue(
      manifest.chunks.map((chunk) => ({
        ragFileId: 'rag-fixture',
        chunkId: chunk.id,
        retrievalRevision: manifest.retrievalRevision,
        text: chunk.rawText,
        score: 1,
      })),
    );
    jest.spyOn(rag, 'ragFileId').mockReturnValue('rag-fixture');
    const input = {
      rag,
      processing,
      principal: { tenantId, ownerUserId },
      authority: { profileId: profile.id, fingerprint: profile.embeddingFingerprint },
      documents: [second],
      query: 'XZ17 limit',
      topK: 6,
      tokenBudget: 5000,
      countTokens: (value: string) => value.length,
      revalidate: async () => true,
    };
    const result = await retrieveKnowledge(input);
    expect(result.matches[0].text).toContain('Limit = 9');
    expect(result.matches[0]).toMatchObject({ mode: 'TABLE', tableId: 'table', page: 1 });
    expect(ragSearch).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(result)).not.toContain('RETIRED_SUMMARY_SENTINEL');
    Object.assign(request, {
      params: { id: base.id },
      body: {
        processingSettings: {
          enhancedRetrieval: true,
          knowledgeTokenLimit: 12000,
          autoSummary: true,
          summaryModel: 'retired',
          summaryEndpoint: 'retired',
        },
      },
    });
    const response = Object.assign(Object.create(express.response) as Response, {
      status: jest.fn().mockReturnThis(),
      json: jest.fn().mockReturnThis(),
    });
    await inTenant(() => createKnowledgeBaseHandlers(service).update(request, response));
    expect(response.status).toHaveBeenCalledWith(400);
    expect(response.json).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'KNOWLEDGE_BASE_INVALID_REQUEST' }),
    );
  });

  test('old summary settings fail schema validation safely, while current payloads succeed', () => {
    const current = { enhancedParsing: true, enhancedRetrieval: true, knowledgeTokenLimit: 12000 };
    const retired = {
      ...current,
      autoSummary: true,
      summaryEndpoint: 'retired',
      summaryModel: 'retired',
    };
    expect(updateKnowledgeBaseSchema.safeParse({ processingSettings: current }).success).toBe(true);
    expect(updateKnowledgeBaseSchema.safeParse({ processingSettings: retired }).success).toBe(
      false,
    );
    expect(
      createKnowledgeBaseSchema.safeParse({
        name: 'Fixture',
        embeddingProfileId: profile.id,
        processingSettings: retired,
      }).success,
    ).toBe(false);
  });

  test('Meili document navigation searches and retrieves only stable metadata even for old records', async () => {
    mockLexicalInitialization();
    const client = new MeiliSearch({ host: 'http://fixture.invalid' });
    const metadata = {
      id: 'fixture-hit',
      tenantId,
      knowledgeBaseId: 'bound-base',
      documentId: 'fixture-doc',
      retrievalRevision: 'fixture-revision',
      title: 'Fixture title',
    };
    const search = jest.spyOn(Index.prototype, 'search').mockResolvedValue({
      hits: [metadata],
      query: 'XZ17',
      processingTimeMs: 0,
      limit: 4,
      offset: 0,
      estimatedTotalHits: 1,
    });
    const lexical = createKnowledgeLexicalClient(client);
    const result = await lexical.search({ tenantId, documents: [metadata] }, 'XZ17');
    expect(result.documents).toEqual([metadata]);
    const options = search.mock.calls[0][1]!;
    expect(options.attributesToSearchOn).toBeUndefined();
    expect(Index.prototype.updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({ searchableAttributes: ['title', 'identifiers', 'sectionTitles'] }),
    );
    expect(options.attributesToRetrieve).not.toContain('summary');
    expect(JSON.stringify(options)).not.toContain('summaryRevision');
    expect(options.filter).toContain('bound-base');
    expect(options.filter).toContain(tenantId);
    expect(lexical).not.toHaveProperty('summaries');
  });
  test('historical duplicate navigation entries cannot crowd other authorized documents out', async () => {
    mockLexicalInitialization();
    const records = Array.from({ length: 4 }, (_, index) => ({
      id: `hit-${index}`,
      tenantId,
      knowledgeBaseId: 'bound-base',
      documentId: `doc-${index}`,
      retrievalRevision: 'fixture-revision',
      title: `Title ${index}`,
    }));
    const response = (hits: typeof records) => ({
      hits,
      query: 'Fixture',
      processingTimeMs: 0,
      limit: 4,
      offset: 0,
      estimatedTotalHits: hits.length,
    });
    const search = jest
      .spyOn(Index.prototype, 'search')
      .mockResolvedValueOnce(response(Array.from({ length: 4 }, () => records[0])))
      .mockResolvedValueOnce(response([]))
      .mockResolvedValueOnce(response(records.slice(1)));
    const lexical = createKnowledgeLexicalClient(
      new MeiliSearch({ host: 'http://fixture.invalid' }),
    );
    const result = await lexical.search({ tenantId, documents: records }, 'Fixture');
    expect(result.documents.map((hit) => hit.documentId)).toEqual(
      records.map((hit) => hit.documentId),
    );
    expect(search.mock.calls[2][1]?.filter).toContain('AND documentId != "doc-0"');
    expect(search.mock.calls[2][1]?.limit).toBe(3);
  });
});
