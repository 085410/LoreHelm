import mongoose from 'mongoose';
import {
  inspectSkillDependencies,
  applySkillDependencyDrift,
  skillDependencyNotice,
} from '../runtime/dependencies';
import { buildBusinessSkillBlockedReply } from '../runtime/capabilities';
import type { CapabilityRuntimePlan } from '../runtime/capabilities';

const drift = {
  missingMappingIds: ['removed'],
  changedMappingIds: [],
  unpublishedTools: [{ capabilityKey: 'cap', toolName: 'query_observations' }],
};
const base: CapabilityRuntimePlan = {
  status: 'RESOLVED',
  effectiveToolKeys: ['query_existing'],
  coverage: [],
  missingRequirements: [],
  resolvedScopes: [],
};

test('partial publication drift preserves the exact effective tool set without authorizing replacements', () => {
  const result = applySkillDependencyDrift(base, drift);
  expect(result.status).toBe('PARTIAL');
  expect(result.effectiveToolKeys).toBe(base.effectiveToolKeys);
  expect(skillDependencyNotice(drift)).toContain('重新发布');
});

test.each(['RUNTIME_AUTHORIZATION_DENIED', 'SCOPE_NOT_SUPPORTED'])(
  'publication diagnostics do not relabel independent denial %s',
  (reason) => {
    expect(
      applySkillDependencyDrift(
        { ...base, status: 'UNAVAILABLE', effectiveToolKeys: [], reason },
        drift,
      ).reason,
    ).toBe(reason);
  },
);

test('zero effective tools explain publication repair rather than permission or missing-data claims', () => {
  const plan = applySkillDependencyDrift({ ...base, effectiveToolKeys: [] }, drift);
  expect(buildBusinessSkillBlockedReply(plan)).toContain('重新发布');
  expect(plan.effectiveToolKeys).toEqual([]);
});

test('changed published references require review even when the question does not match their scenario', () => {
  const id = new mongoose.Types.ObjectId();
  const result = inspectSkillDependencies(
    [{ mappingId: String(id), contractFingerprint: 'old' }],
    [
      {
        _id: id,
        capabilityKey: 'other-scenario',
        toolName: 'other_tool',
        contractFingerprint: 'new',
      },
    ],
    ['active-scenario'],
  );
  expect(result).toEqual({
    missingMappingIds: [],
    changedMappingIds: [String(id)],
    unpublishedTools: [],
  });
});
