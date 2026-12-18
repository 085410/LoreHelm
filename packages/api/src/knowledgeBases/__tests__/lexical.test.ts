import { Index, MeiliSearch } from 'meilisearch';
import { createKnowledgeLexicalClient } from '../lexical';

const scope = {
  tenantId: 'alpha',
  documents: [{ knowledgeBaseId: 'base', documentId: 'doc', retrievalRevision: 'revision' }],
};

function fixture() {
  const client = new MeiliSearch({ host: 'http://fixture.invalid' });
  const queued = {
    taskUid: 1,
    indexUid: 'fixture',
    status: 'enqueued' as const,
    type: 'indexCreation' as const,
    enqueuedAt: new Date(),
  };
  const create = jest.spyOn(client, 'createIndex').mockResolvedValue(queued);
  const settings = jest.spyOn(Index.prototype, 'updateSettings').mockResolvedValue(queued);
  const remove = jest.spyOn(Index.prototype, 'deleteDocuments').mockResolvedValue(queued);
  const wait = jest.spyOn(client, 'waitForTask').mockResolvedValue({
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
  return { lexical: createKnowledgeLexicalClient(client), create, settings, remove, wait };
}

afterEach(() => jest.restoreAllMocks());

test('concurrent cleanup waits for shared initialization and keeps tenant and document filters', async () => {
  const { lexical, create, settings, remove } = fixture();
  let release = () => {};
  settings.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = () =>
          resolve({
            taskUid: 1,
            indexUid: 'fixture',
            status: 'enqueued',
            type: 'settingsUpdate',
            enqueuedAt: new Date(),
          });
      }),
  );
  const deleting = lexical.remove(scope);
  const revision = lexical.removeRevision(scope);
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(remove).not.toHaveBeenCalled();
  release();
  await Promise.all([deleting, revision]);
  expect(create).toHaveBeenCalledTimes(2);
  expect(settings).toHaveBeenCalledTimes(2);
  expect(remove).toHaveBeenCalledTimes(4);
  for (const [options] of remove.mock.calls) {
    expect(options).toEqual({ filter: expect.stringContaining('tenantId = "alpha"') });
    expect(options).toEqual({ filter: expect.stringContaining('knowledgeBaseId = "base"') });
    expect(options).toEqual({ filter: expect.stringContaining('documentId = "doc"') });
  }
});

test('a failed initialization allows retry without dropping the cleanup filter', async () => {
  const { lexical, settings, remove } = fixture();
  settings.mockRejectedValueOnce(new Error('Temporary search outage'));
  await expect(lexical.remove(scope)).rejects.toThrow('Temporary search outage');
  expect(remove).not.toHaveBeenCalled();
  await lexical.remove(scope);
  expect(remove).toHaveBeenCalledTimes(2);
  expect(settings).toHaveBeenLastCalledWith(
    expect.objectContaining({
      filterableAttributes: ['tenantId', 'knowledgeBaseId', 'documentId', 'retrievalRevision'],
    }),
  );
});

test('empty or invalid authority never initializes or deletes an index', async () => {
  const { lexical, create, remove } = fixture();
  await lexical.remove({ tenantId: 'alpha', documents: [] });
  await expect(
    lexical.remove({ ...scope, documents: [{ ...scope.documents[0], documentId: '' }] }),
  ).rejects.toThrow('KNOWLEDGE_LEXICAL_SCOPE_INVALID');
  expect(create).not.toHaveBeenCalled();
  expect(remove).not.toHaveBeenCalled();
});

test('keyword document and chunk HTTP searches receive the current cancellation signal and scope', async () => {
  const { lexical } = fixture();
  const controller = new AbortController();
  const search = jest.spyOn(Index.prototype, 'search').mockResolvedValue({
    hits: [],
    query: 'fixture',
    processingTimeMs: 0,
    limit: 20,
    offset: 0,
    estimatedTotalHits: 0,
  });
  await lexical.search(scope, 'fixture', controller.signal);
  expect(search).toHaveBeenCalledTimes(2);
  for (const [, options, config] of search.mock.calls) {
    expect(config?.signal).toBe(controller.signal);
    expect(options?.filter).toContain('tenantId = "alpha"');
    expect(options?.filter).toContain('retrievalRevision = "revision"');
  }
});

test('an already stopped keyword request cannot initialize an index or issue searches', async () => {
  const { lexical, create } = fixture();
  const controller = new AbortController();
  controller.abort();
  const search = jest.spyOn(Index.prototype, 'search');
  await expect(lexical.search(scope, 'fixture', controller.signal)).rejects.toMatchObject({
    name: 'AbortError',
  });
  expect(create).not.toHaveBeenCalled();
  expect(search).not.toHaveBeenCalled();
});
