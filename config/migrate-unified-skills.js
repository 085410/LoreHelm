const path = require('path');
const fs = require('fs');
const mongoose = require('mongoose');
require('dotenv').config({ path: path.resolve(__dirname, '..', '.env'), quiet: true });

function parseArgs(argv) {
  const result = {};
  for (let index = 0; index < argv.length; index++) {
    const key = argv[index];
    if (key === '--dry-run') continue;
    if (key === '--apply') {
      result.apply = true;
      continue;
    }
    if (
      ![
        '--scope',
        '--tenant-id',
        '--source-skill',
        '--target-skill',
        '--source-resource',
        '--target-resource',
        '--assistant-ids',
        '--mapping-ids',
        '--output',
        '--inventory-skill-ids',
        '--inventory-output',
        '--contract-output',
        '--plan',
        '--actor-id',
        '--stage',
        '--checkpoint',
        '--confirm-plan-digest',
        '--target-checkpoint',
      ].includes(key) ||
      !argv[index + 1]
    )
      throw new Error('Invalid or incomplete migration argument');
    result[key.slice(2)] = argv[++index];
  }
  if (result.apply) {
    for (const key of ['plan', 'actor-id', 'stage', 'checkpoint', 'confirm-plan-digest'])
      if (!result[key]) throw new Error(`Required apply parameter: --${key}`);
    if (!['target', 'bindings', 'retire'].includes(result.stage))
      throw new Error('Unknown migration stage');
    if (result.stage === 'bindings' && !result['target-checkpoint'])
      throw new Error('Binding stage requires --target-checkpoint');
    return result;
  }
  for (const key of [
    'scope',
    'source-skill',
    'target-skill',
    'source-resource',
    'target-resource',
    'assistant-ids',
    'mapping-ids',
    'output',
  ])
    if (!result[key]) throw new Error(`Required explicit parameter: --${key}`);
  if (!['PLATFORM', 'TENANT'].includes(result.scope))
    throw new Error('Scope must be PLATFORM or TENANT');
  if (result.scope === 'TENANT' && !result['tenant-id'])
    throw new Error('TENANT requires --tenant-id');
  return result;
}
async function applyTarget(options) {
  const {
    applyUnifiedSkillTarget,
    applyUnifiedSkillBindings,
    assertSkillRetirementWriterProtocol,
  } = require('@lorehelm/api');
  const plan = JSON.parse(fs.readFileSync(path.resolve(options.plan), 'utf8'));
  if (plan.planDigest !== options['confirm-plan-digest'])
    throw new Error('Reviewed plan digest does not match explicit approval');
  if (plan.blockers.length) throw new Error(`Migration blocked: ${plan.blockers.join(', ')}`);
  if (options.stage === 'retire') return assertSkillRetirementWriterProtocol();
  if (!process.env.MONGO_URI) throw new Error('MONGO_URI is required');
  const checkpointPath = path.resolve(options.checkpoint);
  const checkpoint = fs.existsSync(checkpointPath)
    ? JSON.parse(fs.readFileSync(checkpointPath, 'utf8'))
    : undefined;
  try {
    await mongoose.connect(process.env.MONGO_URI, {
      autoIndex: false,
      autoCreate: false,
      serverSelectionTimeoutMS: 10000,
    });
    const saveCheckpoint = async (value) => {
      const temporaryPath = `${checkpointPath}.tmp`;
      fs.writeFileSync(temporaryPath, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
      fs.renameSync(temporaryPath, checkpointPath);
    };
    if (options.stage === 'target') {
      const result = await applyUnifiedSkillTarget({
        mongoose,
        plan,
        actorId: options['actor-id'],
        checkpoint,
        saveCheckpoint,
      });
      console.log(
        JSON.stringify({
          stage: result.stage,
          planDigest: result.planDigest,
          checkpoint: options.checkpoint,
        }),
      );
      return;
    }
    const targetCheckpoint = JSON.parse(
      fs.readFileSync(path.resolve(options['target-checkpoint']), 'utf8'),
    );
    let product;
    if (plan.scope === 'PLATFORM') {
      require('module-alias')({ base: path.resolve(__dirname, '..', 'api') });
      const {
        createAgentProductDistributionServiceWired,
      } = require('../api/server/services/AgentProductDistribution');
      product = createAgentProductDistributionServiceWired();
    }
    const result = await applyUnifiedSkillBindings({
      mongoose,
      plan,
      actorId: options['actor-id'],
      checkpoint: checkpoint ?? {
        planDigest: plan.planDigest,
        target: targetCheckpoint,
        completed: [],
      },
      product,
      saveCheckpoint,
    });
    console.log(
      JSON.stringify({
        stage: 'BINDINGS',
        planDigest: result.planDigest,
        completed: result.completed.length,
        checkpoint: options.checkpoint,
      }),
    );
  } finally {
    const { closeCliRuntime } = require('./closeCli');
    await closeCliRuntime();
  }
}
async function main(argv = process.argv.slice(2)) {
  const options = parseArgs(argv);
  if (options.apply) return await applyTarget(options);
  const {
    planUnifiedSkillMigration,
    describeUnifiedSkillMigrationInventory,
    describeUnifiedSkillContractEvidence,
    fingerprintMCPToolSchema,
  } = require('@lorehelm/api');
  if (!process.env.MONGO_URI) throw new Error('MONGO_URI is required');
  const client = new mongoose.mongo.MongoClient(process.env.MONGO_URI, {
    serverSelectionTimeoutMS: 10000,
  });
  const ids = [options['source-skill'], options['target-skill']].map(
    (id) => new mongoose.Types.ObjectId(id),
  );
  const assistantIds =
    options['assistant-ids'] === 'none' ? [] : options['assistant-ids'].split(',');
  const mappingIds = options['mapping-ids'] === 'none' ? [] : options['mapping-ids'].split(',');
  const normalize = (record) => ({
    ...record,
    id: String(record._id),
    _id: undefined,
    updatedAt: record.updatedAt?.toISOString(),
    publishedRevisionId: record.publishedRevisionId
      ? String(record.publishedRevisionId)
      : undefined,
    draftRevisionId: record.draftRevisionId ? String(record.draftRevisionId) : undefined,
    skillId: record.skillId ? String(record.skillId) : undefined,
  });
  try {
    await client.connect();
    const db = client.db();
    const skills = (
      await db
        .collection('businessskills')
        .find(
          { _id: { $in: ids } },
          {
            projection: {
              name: 1,
              ownershipScope: 1,
              tenantId: 1,
              status: 1,
              updatedAt: 1,
              publishedRevisionId: 1,
              draftRevisionId: 1,
            },
          },
        )
        .toArray()
    ).map(normalize);
    const revisionIds = skills
      .filter((skill) => skill.publishedRevisionId)
      .map((skill) => new mongoose.Types.ObjectId(skill.publishedRevisionId));
    const revisions = (
      await db
        .collection('businessskillrevisions')
        .find(
          { _id: { $in: revisionIds } },
          {
            projection: {
              skillId: 1,
              state: 1,
              instructions: 1,
              routingDescriptor: 1,
              resources: 1,
              requiredCapabilities: 1,
              toolMembers: 1,
              updatedAt: 1,
            },
          },
        )
        .toArray()
    ).map(normalize);
    const capabilityKeys = [
      ...new Set(
        revisions.flatMap((revision) =>
          [
            ...(revision.requiredCapabilities ?? []),
            ...(revision.resources ?? []).flatMap(
              (resource) => resource.requiredCapabilities ?? [],
            ),
          ].map((requirement) => requirement.key),
        ),
      ),
    ];
    const scopeFilter = {
      ownershipScope: options.scope,
      ...(options.scope === 'TENANT'
        ? { tenantId: options['tenant-id'] }
        : { tenantId: { $in: [null, ''] } }),
    };
    const mappings = (
      await db
        .collection('capabilitytoolmappings')
        .find(
          { capabilityKey: { $in: capabilityKeys }, ...scopeFilter },
          {
            projection: {
              capabilityKey: 1,
              ownershipScope: 1,
              tenantId: 1,
              status: 1,
              contractFingerprint: 1,
              updatedAt: 1,
              version: 1,
            },
          },
        )
        .toArray()
    ).map(normalize);
    const references = [];
    for (const [collection, kind] of [
      ['agents', 'ASSISTANT'],
      ['agentcatalogs', 'CATALOG'],
    ]) {
      const records = await db
        .collection(collection)
        .find(
          { 'skillBindings.skillId': { $in: ids } },
          { projection: { id: 1, tenantId: 1, skillBindings: 1, updatedAt: 1 } },
        )
        .toArray();
      for (const record of records)
        for (const binding of record.skillBindings ?? [])
          if (ids.map(String).includes(String(binding.skillId)))
            references.push({
              id: record.id ?? String(record._id),
              kind,
              tenantId: record.tenantId,
              skillId: String(binding.skillId),
              revisionId: binding.revisionId ? String(binding.revisionId) : undefined,
              updatedAt: record.updatedAt?.toISOString(),
            });
    }
    const referencedCatalogIds = references
      .filter(
        (reference) =>
          reference.kind === 'CATALOG' && reference.skillId === options['source-skill'],
      )
      .map((reference) => new mongoose.Types.ObjectId(reference.id));
    const assignedEntitlements = await db
      .collection('tenantagententitlements')
      .find(
        {
          catalogId: { $in: referencedCatalogIds },
          provisionedAgentId: { $exists: true, $ne: null },
        },
        { projection: { catalogId: 1, tenantId: 1, provisionedAgentId: 1 } },
      )
      .toArray();
    const assignedAgents = await db
      .collection('agents')
      .find(
        { _id: { $in: assignedEntitlements.map((entitlement) => entitlement.provisionedAgentId) } },
        { projection: { id: 1, tenantId: 1, updatedAt: 1 } },
      )
      .toArray();
    const distributions = assignedEntitlements.flatMap((entitlement) => {
      const agent = assignedAgents.find(
        (record) => String(record._id) === String(entitlement.provisionedAgentId),
      );
      if (!agent) return [];
      return [
        {
          catalogId: String(entitlement.catalogId),
          entitlementId: String(entitlement._id),
          tenantId: entitlement.tenantId,
          agentId: agent.id,
          agentObjectId: String(agent._id),
          updatedAt: agent.updatedAt?.toISOString(),
        },
      ];
    });
    const plan = planUnifiedSkillMigration({
      scope: options.scope,
      tenantId: options['tenant-id'],
      sourceSkillId: options['source-skill'],
      targetSkillId: options['target-skill'],
      sourceResourceKey: options['source-resource'],
      targetResourceKey: options['target-resource'],
      assistantIds,
      mappingIds,
      skills,
      revisions,
      references,
      mappings,
      distributions,
    });
    if (options['contract-output']) {
      const mappingEvidence = (
        await db
          .collection('capabilitytoolmappings')
          .find(
            {
              _id: { $in: mappingIds.map((id) => new mongoose.Types.ObjectId(id)) },
              ...scopeFilter,
            },
            {
              projection: {
                capabilityKey: 1,
                ownershipScope: 1,
                tenantId: 1,
                status: 1,
                providerKind: 1,
                providerId: 1,
                toolName: 1,
                contractSnapshot: 1,
                contractFingerprint: 1,
                updatedAt: 1,
                version: 1,
              },
            },
          )
          .toArray()
      ).map((record) => ({ ...normalize(record), providerId: String(record.providerId) }));
      const providerIds = [...new Set(mappingEvidence.map((mapping) => mapping.providerId))].map(
        (id) => new mongoose.Types.ObjectId(id),
      );
      const catalogs = await db
        .collection('mcpservicecatalogs')
        .find({ _id: { $in: providerIds } }, { projection: { name: 1, 'toolInventory.tools': 1 } })
        .toArray();
      const materialized = await db
        .collection('mcpservers')
        .find(
          { catalogId: { $in: providerIds } },
          { projection: { catalogId: 1, 'config.toolContracts': 1 } },
        )
        .toArray();
      const tools = (contracts, name) =>
        (contracts ?? []).map((tool) => ({
          providerName: name ?? 'Metadata',
          toolName: tool.name,
          description: tool.description,
          inputSchema: tool.inputSchema ?? {},
          ...(tool.outputSchema ? { outputSchema: tool.outputSchema } : {}),
        }));
      const providers = [
        ...catalogs.map((record) => ({
          id: String(record._id),
          kind: 'CATALOG',
          providerId: String(record._id),
          tools: tools(record.toolInventory?.tools, record.name),
        })),
        ...materialized.map((record) => ({
          id: String(record._id),
          kind: 'MATERIALIZED',
          providerId: String(record.catalogId),
          tools: tools(record.config?.toolContracts),
        })),
      ];
      const evidence = describeUnifiedSkillContractEvidence({
        mappings: mappingEvidence,
        providers,
      });
      if (evidence.some((tool) => tool.status !== 'CONSISTENT_STORED_EVIDENCE')) {
        plan.blockers.push('STORED_CONTRACT_DRIFT_REQUIRES_REFRESH_AND_CONFIRMATION');
        plan.blockers.sort();
        const body = { ...plan };
        delete body.planDigest;
        plan.planDigest = fingerprintMCPToolSchema(body);
      }
      fs.writeFileSync(
        path.resolve(options['contract-output']),
        `${JSON.stringify({ offlineStoredEvidenceOnly: true, runtimeAuthorizationNotEvaluated: true, tools: evidence }, null, 2)}\n`,
        { mode: 0o600 },
      );
    }
    if (options['inventory-skill-ids']) {
      if (!options['inventory-output']) throw new Error('Inventory output path is required');
      const inspectIds = options['inventory-skill-ids']
        .split(',')
        .map((id) => new mongoose.Types.ObjectId(id));
      const inspectSkills = (
        await db
          .collection('businessskills')
          .find(
            { _id: { $in: inspectIds } },
            {
              projection: {
                name: 1,
                ownershipScope: 1,
                tenantId: 1,
                status: 1,
                updatedAt: 1,
                publishedRevisionId: 1,
                draftRevisionId: 1,
              },
            },
          )
          .toArray()
      ).map(normalize);
      const inspectRevisions = (
        await db
          .collection('businessskillrevisions')
          .find(
            {
              _id: {
                $in: inspectSkills
                  .filter((skill) => skill.publishedRevisionId)
                  .map((skill) => new mongoose.Types.ObjectId(skill.publishedRevisionId)),
              },
            },
            {
              projection: {
                skillId: 1,
                state: 1,
                instructions: 1,
                routingDescriptor: 1,
                resources: 1,
                requiredCapabilities: 1,
                toolMembers: 1,
                updatedAt: 1,
              },
            },
          )
          .toArray()
      ).map(normalize);
      const inspectReferences = [];
      for (const [collection, kind] of [
        ['agents', 'ASSISTANT'],
        ['agentcatalogs', 'CATALOG'],
      ]) {
        const records = await db
          .collection(collection)
          .find(
            { 'skillBindings.skillId': { $in: inspectIds } },
            { projection: { id: 1, tenantId: 1, skillBindings: 1, updatedAt: 1 } },
          )
          .toArray();
        for (const record of records)
          for (const binding of record.skillBindings ?? [])
            if (inspectIds.map(String).includes(String(binding.skillId)))
              inspectReferences.push({
                id: record.id ?? String(record._id),
                kind,
                tenantId: record.tenantId,
                skillId: String(binding.skillId),
                revisionId: binding.revisionId ? String(binding.revisionId) : undefined,
                updatedAt: record.updatedAt?.toISOString(),
              });
      }
      const dimensionFilters = inspectSkills.map((skill) => ({
        ownershipScope: skill.ownershipScope,
        tenantId: skill.ownershipScope === 'TENANT' ? skill.tenantId : { $in: [null, ''] },
        key: {
          $in: [
            ...new Set(
              (
                inspectRevisions.find((revision) => revision.skillId === skill.id)?.resources ?? []
              ).flatMap((resource) =>
                (resource.conditions ?? [])
                  .map((condition) => condition.dimensionKey)
                  .filter(Boolean),
              ),
            ),
          ],
        },
      }));
      const dimensions = await db
        .collection('contextdimensioncatalogs')
        .find(
          { $or: dimensionFilters },
          {
            projection: {
              _id: 0,
              key: 1,
              name: 1,
              ownershipScope: 1,
              tenantId: 1,
              'values.key': 1,
              'values.name': 1,
              'values.status': 1,
            },
          },
        )
        .toArray();
      const inventory = describeUnifiedSkillMigrationInventory({
        skills: inspectSkills,
        revisions: inspectRevisions,
        references: inspectReferences,
        dimensions,
      });
      fs.writeFileSync(
        path.resolve(options['inventory-output']),
        `${JSON.stringify(inventory, null, 2)}\n`,
        { mode: 0o600 },
      );
    }
    fs.writeFileSync(path.resolve(options.output), `${JSON.stringify(plan, null, 2)}\n`, {
      mode: 0o600,
    });
    console.log(
      JSON.stringify(
        {
          mode: plan.mode,
          planDigest: plan.planDigest,
          skills: skills.length,
          revisions: revisions.length,
          mappings: mappings.length,
          references: references.length,
          blockers: plan.blockers,
          output: options.output,
        },
        null,
        2,
      ),
    );
  } finally {
    await client.close();
  }
}
if (require.main === module)
  main().catch((error) => {
    if (
      error.message.startsWith('Migration blocked:') ||
      error.message.startsWith('Migration retirement blocked:')
    ) {
      console.error(error.message);
      process.exitCode = 1;
      return;
    }
    console.error(
      'Migration command failed. Check plan blockers, checkpoint state, required parameters, local compiled exports and database connectivity. Dry-run mode performs no business writes.',
    );
    process.exitCode = 1;
  });
module.exports = { parseArgs, main };
