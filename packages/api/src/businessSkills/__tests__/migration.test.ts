import mongoose from 'mongoose';
import {
  applyUnifiedSkillBindings,
  replaceMigratedSkillBindings,
  assertSkillRetirementWriterProtocol,
  assertCompletedSkillBinding,
  reviewedSkillDistributionAssignments,
} from '../bindings';
import { applyUnifiedSkillTarget } from '../apply';
import { planUnifiedSkillMigration, executeUnifiedSkillMigration } from '../migration';
import type { SkillMigrationInput, SkillMigrationAdapters } from '../migration';
const input = (): SkillMigrationInput => ({
  scope: 'PLATFORM',
  sourceSkillId: 'source',
  targetSkillId: 'target',
  sourceResourceKey: 'province',
  targetResourceKey: 'province',
  assistantIds: ['assistant'],
  mappingIds: ['mapping'],
  businessRulesConfirmed: true,
  liveContractsConfirmed: true,
  skills: ['source', 'target'].map((id) => ({
    id,
    name: id,
    ownershipScope: 'PLATFORM',
    status: 'ACTIVE',
    updatedAt: '2026-09-29T00:00:00Z',
    publishedRevisionId: `${id}-revision`,
  })),
  revisions: ['source', 'target'].map((id) => ({
    id: `${id}-revision`,
    skillId: id,
    state: 'PUBLISHED',
    updatedAt: '2026-09-29T00:00:00Z',
    instructions: 'PRIVATE_BUSINESS_RULE',
    routingDescriptor: 'PRIVATE_ROUTING',
    requiredCapabilities: [],
    resources: [
      {
        resourceKey: 'province',
        name: 'Province',
        content: 'PRIVATE_REGION_RULE',
        status: 'ACTIVE',
        conditions: [{ dimensionKey: 'region', values: ['province'] }],
        requiredCapabilities: [{ key: 'cap.tools' }],
      },
    ],
  })),
  references: [{ id: 'assistant', kind: 'ASSISTANT', skillId: 'source' }],
  mappings: [
    {
      id: 'mapping',
      capabilityKey: 'cap.tools',
      ownershipScope: 'PLATFORM',
      status: 'ACTIVE',
      contractFingerprint: 'a'.repeat(64),
      updatedAt: '2026-09-29T00:00:00Z',
      version: 1,
    },
  ],
});

test('dry-run is deterministic, redacts business instructions and blocks unconfirmed contracts/pinned references', () => {
  const fixture = input();
  const before = JSON.stringify(fixture);
  const plan = planUnifiedSkillMigration(fixture);
  expect(plan.planDigest).toBe(planUnifiedSkillMigration(fixture).planDigest);
  expect(JSON.stringify(fixture)).toBe(before);
  expect(JSON.stringify(plan)).not.toContain('PRIVATE_');
  expect(plan.blockers).toEqual([]);
  fixture.references[0].revisionId = 'pinned';
  fixture.liveContractsConfirmed = false;
  fixture.mappingIds = [];
  expect(planUnifiedSkillMigration(fixture).blockers).toEqual(
    expect.arrayContaining([
      'PINNED_REFERENCE:ASSISTANT:assistant',
      'LIVE_CONTRACT_EVIDENCE_UNCONFIRMED',
      'MAPPING_NOT_ALLOWLISTED:mapping',
    ]),
  );
});

test('checkpoint resume is idempotent and concurrent edits or remaining references stop execution', async () => {
  const plan = planUnifiedSkillMigration(input());
  const applied: string[] = [];
  const adapters: SkillMigrationAdapters = {
    revalidate: async () => true,
    applyStep: async (step) => {
      applied.push(step);
      return step;
    },
    hasSourceReferences: async () => false,
    saveCheckpoint: async () => undefined,
  };
  const checkpoint = await executeUnifiedSkillMigration(plan, adapters);
  await executeUnifiedSkillMigration(plan, adapters, checkpoint);
  expect(applied).toEqual(plan.steps);
  await expect(
    executeUnifiedSkillMigration(plan, { ...adapters, revalidate: async () => false }),
  ).rejects.toThrow('optimistic concurrency');
  await expect(
    executeUnifiedSkillMigration(plan, { ...adapters, hasSourceReferences: async () => true }),
  ).rejects.toThrow('still has references');
  await expect(
    executeUnifiedSkillMigration(
      planUnifiedSkillMigration({ ...input(), liveContractsConfirmed: false }),
      adapters,
    ),
  ).rejects.toThrow('Migration blocked');
});

test('production target stage rejects blocked or tampered review plans before database access', async () => {
  const blocked = planUnifiedSkillMigration({ ...input(), liveContractsConfirmed: false });
  const args = { mongoose, plan: blocked, actorId: 'actor', saveCheckpoint: async () => undefined };
  await expect(applyUnifiedSkillTarget(args)).rejects.toThrow('Migration blocked');
  await expect(
    applyUnifiedSkillTarget({ ...args, plan: { ...blocked, blockers: [] } }),
  ).rejects.toThrow('digest is invalid');
  expect(mongoose.connection.readyState).toBe(0);
});

test('binding replacement retains independent pinned skills, deduplicates target and rejects source/target pins', () => {
  const source = new mongoose.Types.ObjectId('000000000000000000000001');
  const target = new mongoose.Types.ObjectId('000000000000000000000002');
  const other = new mongoose.Types.ObjectId('000000000000000000000003');
  const revision = new mongoose.Types.ObjectId('000000000000000000000004');
  const unrelated = { skillId: other, revisionId: revision };
  expect(
    replaceMigratedSkillBindings(
      [{ skillId: source }, unrelated, { skillId: target }],
      String(source),
      String(target),
    ),
  ).toEqual([unrelated, { skillId: target }]);
  expect(
    replaceMigratedSkillBindings([{ skillId: source }, unrelated], String(source), String(target)),
  ).toEqual([{ skillId: target }, unrelated]);
  expect(() =>
    replaceMigratedSkillBindings(
      [{ skillId: source, revisionId: revision }],
      String(source),
      String(target),
    ),
  ).toThrow('Pinned source');
  expect(() =>
    replaceMigratedSkillBindings(
      [{ skillId: source }, { skillId: target, revisionId: revision }],
      String(source),
      String(target),
    ),
  ).toThrow('Pinned target');
});

test('binding stage rejects incomplete plans and retirement exposes its writer-protocol blocker without DB access', async () => {
  const plan = planUnifiedSkillMigration({ ...input(), liveContractsConfirmed: false });
  await expect(
    applyUnifiedSkillBindings({
      mongoose,
      plan,
      actorId: 'actor',
      checkpoint: {
        planDigest: plan.planDigest,
        target: {
          planDigest: plan.planDigest,
          stage: 'PUBLISHED',
          expected: { updatedAt: '2026-09-29T00:00:00Z' },
        },
        completed: [],
      },
      saveCheckpoint: async () => undefined,
    }),
  ).rejects.toThrow('Migration blocked');
  expect(() => assertSkillRetirementWriterProtocol()).toThrow('already-validated new binding');
  expect(mongoose.connection.readyState).toBe(0);
});

test('resume verifies saved bindings and catalog synchronization requires the complete reviewed distribution set', () => {
  const source = new mongoose.Types.ObjectId('000000000000000000000001');
  const target = new mongoose.Types.ObjectId('000000000000000000000002');
  const check = {
    bindings: [{ skillId: target }],
    actualUpdatedAt: 'snapshot',
    expectedUpdatedAt: 'snapshot',
    sourceId: String(source),
    targetId: String(target),
  };
  expect(() => assertCompletedSkillBinding(check)).not.toThrow();
  expect(() => assertCompletedSkillBinding({ ...check, actualUpdatedAt: 'changed' })).toThrow(
    'checkpoint changed',
  );
  expect(() => assertCompletedSkillBinding({ ...check, bindings: [{ skillId: source }] })).toThrow(
    'checkpoint changed',
  );
  const fixture = input();
  fixture.distributions = [
    {
      catalogId: 'catalog',
      entitlementId: 'entitlement',
      tenantId: 'tenant',
      agentId: 'assistant',
      agentObjectId: 'object-id',
      updatedAt: 'snapshot',
    },
  ];
  const plan = planUnifiedSkillMigration(fixture);
  const assigned = {
    entitlementId: 'entitlement',
    tenantId: 'tenant',
    agentId: 'assistant',
    agentObjectId: 'object-id',
  };
  expect(reviewedSkillDistributionAssignments(plan, 'catalog', [assigned])).toEqual(
    fixture.distributions,
  );
  expect(() =>
    reviewedSkillDistributionAssignments(plan, 'catalog', [
      assigned,
      { ...assigned, agentId: 'unreviewed' },
    ]),
  ).toThrow('Full catalog distribution set');
  expect(() =>
    reviewedSkillDistributionAssignments(
      { ...plan, allowlists: { ...plan.allowlists, assistantIds: [] } },
      'catalog',
      [assigned],
    ),
  ).toThrow('allowlisted');
});
