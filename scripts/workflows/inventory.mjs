import { MongoClient, BSON } from 'mongodb';
import { createHash } from 'node:crypto';
import { mkdir, writeFile, chmod } from 'node:fs/promises';
import { resolve } from 'node:path';
const destination = resolve(process.argv[2] || 'output/private/workflows-20261102');
if (!destination.startsWith(resolve('output/private') + '/'))
  throw new Error('PRIVATE_BACKUP_PATH_REQUIRED');
const reportPath = resolve(process.argv[3] || 'docs/evidence/RateWeave_inventory_20261102.json');
if (!reportPath.startsWith(resolve('docs/evidence') + '/'))
  throw new Error('EVIDENCE_PATH_REQUIRED');
if (!process.env.MONGO_URI) throw new Error('Set MONGO_URI for this deployment');
const client = await MongoClient.connect(process.env.MONGO_URI, {
  serverSelectionTimeoutMS: 5000,
});
try {
  const db = client.db('LoreHelm');
  const [drafts, versions, bindings, workbenches, runs, agents, acls] = await Promise.all([
    db.collection('workflowdrafts').find({}).toArray(),
    db.collection('workflowversions').find({}).toArray(),
    db.collection('workflowbindings').find({}).toArray(),
    db
      .collection('agentworkbenches')
      .find(
        {},
        {
          projection: {
            assistantId: 1,
            tenantId: 1,
            configJson: 1,
            publicationJson: 1,
            publicationRefs: 1,
          },
        },
      )
      .toArray(),
    db
      .collection('workflowruns')
      .find({}, { projection: { workflowId: 1, versionId: 1, tenantId: 1, status: 1, runId: 1 } })
      .toArray(),
    db
      .collection('agents')
      .find({}, { projection: { id: 1, tenantId: 1, name: 1, defaultWorkflowId: 1 } })
      .toArray(),
    db.collection('aclentries').find({ resourceType: 'workflow' }).toArray(),
  ]);
  await mkdir(destination, { recursive: true, mode: 0o700 });
  await chmod(destination, 0o700);
  await writeFile(
    resolve(destination, 'records.ejson'),
    BSON.EJSON.stringify({ drafts, versions, acls }, null, 2),
    { mode: 0o600, flag: 'wx' },
  );
  const activeAgent = (id, tenant) => agents.some((a) => a.id === id && a.tenantId === tenant);
  const parse = (s) => {
    try {
      return JSON.parse(s || 'null');
    } catch {
      return null;
    }
  };
  const orphanVersions = versions.filter(
    (v) => !drafts.some((d) => d.workflowId === v.workflowId && d.tenantId === v.tenantId),
  );
  const orphanWorkflows = [
    ...new Map(orphanVersions.map((v) => [`${v.tenantId}:${v.workflowId}`, v])).values(),
  ];
  const entries = [...drafts, ...orphanWorkflows].map((d) => {
    const releases = versions.filter(
      (v) => v.workflowId === d.workflowId && v.tenantId === d.tenantId,
    );
    const ids = new Set(releases.map((v) => v.versionId));
    const agentRefs = new Set();
    const staleAgentRefs = new Set();
    const record = (id, tenant) => {
      if (tenant === d.tenantId) (activeAgent(id, tenant) ? agentRefs : staleAgentRefs).add(id);
    };
    for (const b of bindings)
      if (b.tenantId === d.tenantId && (b.workflowId === d.workflowId || ids.has(b.versionId)))
        record(b.assistantId, b.tenantId);
    for (const a of agents) if (a.defaultWorkflowId === d.workflowId) record(a.id, a.tenantId);
    for (const w of workbenches) {
      const config = parse(w.configJson);
      const release = parse(w.publicationJson);
      if (
        config?.workflow?.workflowId === d.workflowId ||
        release?.config?.workflow?.workflowId === d.workflowId ||
        release?.workflowId === d.workflowId ||
        w.publicationRefs?.some((r) => r.workflowId === d.workflowId)
      )
        record(w.assistantId, w.tenantId);
    }
    const children = [];
    for (const row of [...drafts, ...versions]) {
      if (row.tenantId !== d.tenantId || row.workflowId === d.workflowId) continue;
      for (const n of parse(row.definitionJson)?.nodes || [])
        if (
          n.type === 'subworkflow' &&
          (n.config.workflowId === d.workflowId || ids.has(n.config.versionId))
        )
          children.push({
            workflowId: row.workflowId,
            versionId: row.versionId || null,
            nodeId: n.id,
          });
    }
    const history = runs.filter(
      (r) => r.tenantId === d.tenantId && (r.workflowId === d.workflowId || ids.has(r.versionId)),
    );
    return {
      workflowId: d.workflowId,
      name: d.name,
      ownerUserId: d.ownerUserId,
      tenantId: d.tenantId,
      draftState: drafts.some((row) => row._id.equals(d._id)) ? 'DRAFT' : 'HISTORY_ONLY',
      revision: d.revision || null,
      publishedVersionId: d.publishedVersionId || null,
      versions: releases.map((v) => ({
        versionId: v.versionId,
        version: v.version,
        purpose: v.purpose || 'release',
      })),
      agentRefs: [...agentRefs],
      staleAgentRefs: [...staleAgentRefs],
      subworkflowRefs: children,
      runs: history,
      definitionDigest: createHash('sha256').update(d.definitionJson).digest('hex'),
      nodeTypes: (parse(d.definitionJson)?.nodes || []).map((n) => n.type),
    };
  });
  const report = {
    environment: 'LoreHelm:27018/LoreHelm',
    backupDirectory: destination,
    drafts: entries.filter((e) => e.draftState === 'DRAFT'),
    versionOnlyWorkflows: entries.filter((e) => e.draftState === 'HISTORY_ONLY'),
    counts: { drafts: drafts.length, versions: versions.length, runs: runs.length },
  };
  await mkdir('docs/evidence', { recursive: true });
  await writeFile(reportPath, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
} finally {
  await client.close();
}
