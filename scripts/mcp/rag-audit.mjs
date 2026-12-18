import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
const require = createRequire(new URL('../../packages/api/package.json', import.meta.url));
const { MongoClient } = require('mongodb');
if (!process.env.MONGO_URI) throw new Error('Set MONGO_URI for this deployment');
const client = new MongoClient(process.env.MONGO_URI, {
  serverSelectionTimeoutMS: 3000,
});
try {
  await client.connect();
  const db = client.db('LoreHelm');
  const names = (await db.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name);
  const counts = {};
  for (const name of names.filter((n) => /knowledge|embedding|workflow|agentworkbench/i.test(n)))
    counts[name] = await db.collection(name).countDocuments();
  const indexes = {};
  for (const name of ['knowledgebases', 'knowledgebasedocuments', 'knowledgebaseaccessgrants']) {
    indexes[name] = (await db.collection(name).listIndexes().toArray()).map(index => ({ name: index.name, unique: index.unique === true }));
  }
  counts.knowledgeFiles = await db.collection('files').countDocuments({ context: 'knowledge_base' });
  const documentStatus = await db.collection('knowledgebasedocuments').aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]).toArray();
  const dependencies = [];
  const refs = (value) => {
    if (!value || typeof value !== 'object') return 0;
    return Object.entries(value).reduce(
      (sum, [key, item]) =>
        sum +
        (/knowledgeBaseIds|knowledgeBases|knowledge_ids/.test(key) && Array.isArray(item)
          ? item.length
          : typeof item === 'string' && /definitionJson|configJson/.test(key)
            ? (() => {
                try {
                  return refs(JSON.parse(item));
                } catch {
                  return 0;
                }
              })()
            : refs(item)),
      0,
    );
  };
  for (const name of names.filter((n) =>
    /^(agents|workflowdrafts|workflowversions|agentworkbenches|agentworkbenchreleases)$/.test(n),
  )) {
    const cursor = db
      .collection(name)
      .find(
        {},
        {
          projection: {
            id: 1,
            workflowId: 1,
            versionId: 1,
            knowledgeBaseIds: 1,
            knowledgeBases: 1,
            definitionJson: 1,
            configJson: 1,
            config: 1,
            published: 1,
          },
        },
      );
    let records = 0,
      references = 0;
    for await (const value of cursor) {
      const n = refs(value);
      if (n) {
        records++;
        references += n;
      }
    }
    dependencies.push({
      collection: name,
      recordsWithKnowledgeReferences: records,
      referenceCount: references,
    });
  }
  const candidateConnections = [];
  for await (const server of db
    .collection('mcpservers')
    .find(
      {},
      {
        projection: {
          _id: 1,
          serverName: 1,
          status: 1,
          'config.title': 1,
          'config.description': 1,
        },
      },
    )) {
    if (
      !/weknora|lorepier/i.test(
        [server.serverName, server.config?.title, server.config?.description].join(' '),
      )
    )
      continue;
    candidateConnections.push({
      identityHash: createHash('sha256').update(String(server._id)).digest('hex').slice(0, 12),
      status: server.status ?? 'ACTIVE',
      candidateOnly: true,
    });
  }
  const result = {
    readOnly: true,
    database: 'LoreHelm',
    counts,
    indexes,
    documentStatus,
    dependencies,
    candidateConnections,
    note: '只读元数据清点，不读取凭据、不删除索引/文件/记录。候选名称匹配仅用于人工审计，不参与技能分类，未验证检索契约等价性或实际连接。',
    legacyAccess:
      '/knowledge (history), /api/knowledge-bases, existing file ACL and download routes retained',
  };
  await writeFile(
    new URL('../../docs/evidence/LoreHelm_v41_rag_audit_20261030.json', import.meta.url),
    JSON.stringify(result, null, 2) + '\n',
  );
  console.log(JSON.stringify(result, null, 2));
} finally {
  await client.close();
}
