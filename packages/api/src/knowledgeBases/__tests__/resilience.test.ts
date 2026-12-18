jest.mock('@langchain/mistralai', () => ({}));

import axios, { AxiosError, AxiosHeaders, CanceledError } from 'axios';
import type { KnowledgeBaseDocumentDTO } from '@lorehelm/data-schemas';
import type { KnowledgeBaseRagClient } from '../rag';
import type { KnowledgeProcessing } from '../processing';
import { createKnowledgeManifest } from '../manifest';
import { retrieveKnowledge } from '../retrieval';
import { createKnowledgeBaseRagClient, KnowledgeBaseRagError } from '../rag';

const principal = { tenantId: 'resilient-tenant', ownerUserId: '000000000000000000000001' };
const authority = { profileId: '000000000000000000000010', fingerprint: 'fixture-fingerprint' };
const query = 'CO standard fixture';
const now = new Date('2026-10-20T00:00:00Z');

async function fixture() {
  const manifest = await createKnowledgeManifest(
    {
      title: 'CO standard fixture.txt',
      sourceHash: 'fixture-source',
      parserVersion: 'fixture',
      capabilities: [],
      limitations: [],
      text: 'CO standard fixture evidence. This is synthetic reference text, not a legal value.',
      blocks: [
        {
          id: 'fixture-paragraph',
          kind: 'paragraph',
          sectionId: 'fixture-section',
          sectionPath: ['CO standard fixture'],
          text: 'CO standard fixture evidence. This is synthetic reference text, not a legal value.',
          start: 0,
          end: 90,
        },
      ],
    },
    {
      tenantId: principal.tenantId,
      knowledgeBaseId: 'fixture-base',
      documentId: 'fixture-document',
      chunkSize: 500,
      chunkOverlap: 0,
    },
  );
  const document: KnowledgeBaseDocumentDTO = {
    id: manifest.documentId,
    knowledgeBaseId: manifest.knowledgeBaseId,
    fileId: 'fixture-file',
    status: 'READY',
    chunkCount: manifest.chunks.length,
    indexedFingerprint: authority.fingerprint,
    retrievalRevision: manifest.retrievalRevision,
    artifactRef: 'fixture-artifact',
    lexicalIndexStatus: 'READY',
    indexedAt: now,
    errorCode: null,
    errorMessage: null,
    createdAt: now,
    updatedAt: now,
  };
  const search = jest.fn<
    ReturnType<KnowledgeBaseRagClient['search']>,
    Parameters<KnowledgeBaseRagClient['search']>
  >(async () => {
    throw new KnowledgeBaseRagError('INTERNAL_BACKEND_TIMEOUT', 'HTTP', 502);
  });
  const rag: KnowledgeBaseRagClient = {
    search,
    ragFileId: (_principal, id) => `rag-${id}`,
    embedFile: async () => {
      throw new Error('No indexing in retrieval fixture');
    },
    deleteFile: async () => {
      throw new Error('No deletion in retrieval fixture');
    },
  };
  const lexicalSearch = jest.fn<
    ReturnType<KnowledgeProcessing['lexical']['search']>,
    Parameters<KnowledgeProcessing['lexical']['search']>
  >(async () => ({
    documents: [],
    chunks: [
      {
        id: manifest.chunks[0].id,
        tenantId: principal.tenantId,
        knowledgeBaseId: manifest.knowledgeBaseId,
        documentId: manifest.documentId,
        retrievalRevision: manifest.retrievalRevision,
      },
    ],
  }));
  const read = jest.fn(async () => manifest);
  const processing: KnowledgeProcessing = {
    lexical: {
      search: lexicalSearch,
      initialize: async () => {},
      check: async () => true,
      index: async () => {},
      remove: async () => {},
      removeRevision: async () => {},
    },
    artifacts: { read, save: async () => 'unused', remove: async () => {} },
  };
  return {
    manifest,
    document,
    search,
    lexicalSearch,
    read,
    input: {
      rag,
      processing,
      principal,
      authority,
      documents: [document],
      query,
      topK: 6,
      tokenBudget: 6000,
      countTokens: (text: string) => text.length,
      revalidate: async () => true,
    },
  };
}

test('a failed vector request uses only scoped current-revision keyword evidence and records its real source', async () => {
  const f = await fixture();
  const result = await retrieveKnowledge(f.input);
  expect(result.mode).toBe('LEXICAL_FALLBACK');
  expect(result.diagnostics).toMatchObject({
    semanticErrorCode: 'INTERNAL_BACKEND_TIMEOUT',
    rawVectorCandidateCount: 0,
    rawKeywordCandidateCount: 1,
  });
  expect(result.matches.length).toBeGreaterThan(0);
  expect(result.matches[0].text).toContain('CO standard fixture evidence');
  expect(result.matches[0].methods).toContain('KEYWORD');
  expect(result.matches[0].methods).not.toContain('SEMANTIC');
  expect(f.search).toHaveBeenCalledTimes(1);
});

test.each([
  ['INTERNAL_GATEWAY_AUTHORIZATION_DENIED', 502],
  ['INTERNAL_GATEWAY_REQUEST_REJECTED', 502],
  ['KNOWLEDGE_BASE_ACCESS_REQUIRED', 403],
  ['EMBEDDING_PROFILE_NOT_AUTHORIZED', 502],
  ['STALE_PROFILE_CONFIGURATION', 502],
  ['NETWORK_POLICY_BLOCKED', 502],
] as const)(
  'authorization/configuration failure %s wrapped as HTTP %i cannot enter keyword fallback',
  async (code, status) => {
    const f = await fixture();
    const denied = new KnowledgeBaseRagError(code, 'HTTP', status);
    f.search.mockRejectedValue(denied);
    await expect(retrieveKnowledge(f.input)).rejects.toBe(denied);
    expect(f.lexicalSearch).not.toHaveBeenCalled();
    expect(f.read).not.toHaveBeenCalled();
  },
);

test('post-failure access revocation prevents any keyword read', async () => {
  const f = await fixture();
  const revalidate = jest.fn().mockResolvedValueOnce(true).mockResolvedValue(false);
  const result = await retrieveKnowledge({ ...f.input, revalidate });
  expect(result.matches).toEqual([]);
  expect(f.lexicalSearch).not.toHaveBeenCalled();
});

test('an unavailable keyword index or both failed channels preserve failure instead of reporting empty success', async () => {
  const f = await fixture();
  f.document.lexicalIndexStatus = 'PENDING';
  await expect(retrieveKnowledge(f.input)).rejects.toMatchObject({
    code: 'INTERNAL_BACKEND_TIMEOUT',
  });
  expect(f.lexicalSearch).not.toHaveBeenCalled();
  f.document.lexicalIndexStatus = 'READY';
  f.lexicalSearch.mockRejectedValue(new Error('fixture keyword unavailable'));
  await expect(retrieveKnowledge(f.input)).rejects.toMatchObject({
    code: 'INTERNAL_BACKEND_TIMEOUT',
  });
});

test('foreign-tenant and stale-revision keyword hits never become evidence', async () => {
  const f = await fixture();
  const correct = (await f.lexicalSearch({ tenantId: principal.tenantId, documents: [] }, query))
    .chunks[0];
  f.lexicalSearch.mockResolvedValue({
    documents: [],
    chunks: [
      { ...correct, tenantId: 'foreign' },
      { ...correct, retrievalRevision: 'stale' },
    ],
  });
  const result = await retrieveKnowledge(f.input);
  expect(result.matches).toEqual([]);
  expect(result.diagnostics.rawKeywordCandidateCount).toBe(0);
  expect(f.read).not.toHaveBeenCalled();
});

test('cancelling the keyword channel propagates the abort without vector fallback or artifact access', async () => {
  const f = await fixture();
  const controller = new AbortController();
  let entered = () => {};
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  f.lexicalSearch.mockImplementation(async () => {
    entered();
    return new Promise(() => {});
  });
  const pending = retrieveKnowledge({ ...f.input, signal: controller.signal });
  await started;
  controller.abort();
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  expect(f.lexicalSearch.mock.calls[0][2]).toBe(controller.signal);
  expect(f.read).not.toHaveBeenCalled();
});

describe('RAG HTTP cancellation and error identity', () => {
  const previousSecret = process.env.JWT_SECRET;
  const previousUrl = process.env.RAG_API_URL;
  beforeAll(() => {
    process.env.JWT_SECRET = 'fixture-rag-secret';
    process.env.RAG_API_URL = 'http://127.0.0.1:1/not-contacted';
  });
  afterAll(() => {
    if (previousSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previousSecret;
    if (previousUrl === undefined) delete process.env.RAG_API_URL;
    else process.env.RAG_API_URL = previousUrl;
  });
  afterEach(() => jest.restoreAllMocks());

  function responseError(detail: string | { code: string }) {
    const error = new AxiosError('fixture response', 'ERR_BAD_REQUEST');
    error.response = {
      status: 404,
      statusText: 'Not Found',
      data: { detail },
      headers: {},
      config: { headers: new AxiosHeaders() },
    };
    return error;
  }

  test('only the documented no-documents 404 is treated as an empty query', async () => {
    const post = jest.spyOn(axios, 'post');
    post.mockRejectedValueOnce(responseError('No documents found for the given query'));
    const client = createKnowledgeBaseRagClient();
    const input = { principal, authority, fileIds: ['fixture-file'], query, topK: 6 };
    await expect(client.search(input)).resolves.toEqual([]);
    post.mockRejectedValueOnce(responseError({ code: 'EMBEDDING_PROFILE_NOT_AUTHORIZED' }));
    await expect(client.search(input)).rejects.toMatchObject({
      code: 'EMBEDDING_PROFILE_NOT_AUTHORIZED',
      httpStatus: 404,
    });
  });

  test('the actual HTTP request receives the user signal and preserves the cancellation reason', async () => {
    const controller = new AbortController();
    const post = jest.spyOn(axios, 'post').mockImplementationOnce(
      async () =>
        new Promise((_resolve, reject) => {
          controller.signal.addEventListener('abort', () => reject(new CanceledError()), {
            once: true,
          });
        }),
    );
    const pending = createKnowledgeBaseRagClient().search({
      principal,
      authority,
      fileIds: ['fixture-file'],
      query,
      topK: 6,
      signal: controller.signal,
    });
    expect(post.mock.calls[0][2]?.signal).toBe(controller.signal);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  });
});
