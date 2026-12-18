const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { createServer } = require('node:net');
const { MeiliSearch } = require('meilisearch');
const { createKnowledgeLexicalClient, KNOWLEDGE_INDEXES } = require('@lorehelm/api');

async function main() {
  const name = `lorehelm-lexical-test-${randomUUID()}`;
  const image = 'getmeili/meilisearch:v1.35.1';
  let started = false;
  let port;
  try {
    execFileSync(
      'docker',
      [
        'run',
        '--pull=never',
        '--rm',
        '--detach',
        '--name',
        name,
        '--publish',
        '127.0.0.1::7700',
        '--env',
        'MEILI_NO_ANALYTICS=true',
        image,
      ],
      { stdio: 'pipe', timeout: 15000 },
    );
    started = true;
    const mapping = execFileSync('docker', ['port', name, '7700/tcp'], { encoding: 'utf8' }).trim();
    assert.match(mapping, /^127\.0\.0\.1:\d+$/);
    port = Number(mapping.split(':')[1]);
    const host = `http://${mapping}`;
    let healthy = false;
    for (let attempt = 0; attempt < 40; attempt++) {
      try {
        healthy = (await fetch(`${host}/health`)).ok;
      } catch {
        /* The isolated service is still starting. */
      }
      if (healthy) break;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    assert.equal(healthy, true);
    const client = new MeiliSearch({ host });
    const wait = (task) => client.waitForTask(task.taskUid, { timeOutMs: 15000, intervalMs: 100 });
    const succeed = async (task) => assert.equal((await wait(await task)).status, 'succeeded');
    const identity = {
      tenantId: 'alpha',
      knowledgeBaseId: 'base',
      documentId: 'doc',
      retrievalRevision: 'current',
    };
    const scope = { tenantId: 'alpha', documents: [identity] };
    const records = [
      { id: 'current', ...identity },
      { id: 'old', ...identity, retrievalRevision: 'old' },
      { id: 'other-doc', ...identity, documentId: 'other-doc' },
      { id: 'other-base', ...identity, knowledgeBaseId: 'other-base' },
      { id: 'other-tenant', ...identity, tenantId: 'beta' },
    ].map((record) => ({ ...record, title: 'XZ17 pollution', rawText: 'XZ17 pollution data' }));
    for (const uid of Object.values(KNOWLEDGE_INDEXES)) {
      await succeed(client.index(uid).addDocuments(records, { primaryKey: 'id' }));
      assert.deepEqual((await client.index(uid).getSettings()).filterableAttributes, []);
    }
    const broken = await wait(
      await client.index(KNOWLEDGE_INDEXES.documents).deleteDocuments({
        filter: 'tenantId = "alpha" AND documentId = "doc"',
      }),
    );
    assert.equal(broken.status, 'failed');
    assert.equal(broken.error.code, 'invalid_document_filter');

    const lexical = createKnowledgeLexicalClient(client);
    const hits = await lexical.search(scope, 'XZ17');
    assert.deepEqual(
      hits.documents.map((hit) => hit.id),
      ['current'],
    );
    assert.deepEqual(
      hits.chunks.map((hit) => hit.id),
      ['current'],
    );
    assert.equal(await lexical.check(), true);
    await lexical.removeRevision(scope);
    const assertRecords = async (ids) => {
      for (const uid of Object.values(KNOWLEDGE_INDEXES)) {
        const documents = await client.index(uid).getDocuments({ limit: 100 });
        assert.deepEqual(documents.results.map((doc) => doc.id).sort(), [...ids].sort());
      }
    };
    await assertRecords(['old', 'other-doc', 'other-base', 'other-tenant']);
    await lexical.remove(scope);
    await lexical.remove(scope);
    await assertRecords(['other-doc', 'other-base', 'other-tenant']);

    // A delete must repair existing indexes even if no search ran in this process.
    for (const uid of Object.values(KNOWLEDGE_INDEXES)) {
      await succeed(client.index(uid).updateSettings({ filterableAttributes: [] }));
      await succeed(client.index(uid).addDocuments(records, { primaryKey: 'id' }));
    }
    await createKnowledgeLexicalClient(client).remove(scope);
    await assertRecords(['other-doc', 'other-base', 'other-tenant']);

    for (const uid of Object.values(KNOWLEDGE_INDEXES)) await succeed(client.deleteIndex(uid));
    const fresh = createKnowledgeLexicalClient(client);
    await fresh.index({
      ...identity,
      title: 'XZ17 pollution',
      text: 'XZ17 pollution data',
      sourceHash: 'fixture',
      parserVersion: 'fixture',
      capabilities: [],
      limitations: [],
      blocks: [],
      chunkingVersion: 'fixture',
      chunkSize: 1000,
      chunkOverlap: 100,
      chunks: [
        {
          id: 'new-chunk',
          chunkIndex: 0,
          rawText: 'XZ17 pollution data',
          embeddingText: 'XZ17 pollution data',
          sectionId: 'section',
          sectionPath: [],
          blockIds: [],
        },
      ],
    });
    assert.equal(await fresh.check(), true);
    const indexed = await fresh.search(scope, 'XZ17');
    assert.equal(indexed.documents.length, 1);
    assert.equal(indexed.chunks.length, 1);
    console.log(
      'VERIFIED: real Meilisearch repairs filters, scopes search and cleanup, and initializes new indexes',
    );
  } finally {
    if (started)
      execFileSync('docker', ['stop', '--time', '5', name], { stdio: 'pipe', timeout: 15000 });
    if (port)
      await new Promise((resolve, reject) => {
        const server = createServer();
        server.once('error', reject);
        server.listen(port, '127.0.0.1', () => server.close(resolve));
      });
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
