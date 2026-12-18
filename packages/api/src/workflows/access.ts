import { createWorkflowModels, getRoleLabelExcludedIds } from '@lorehelm/data-schemas';
import { PermissionBits, PrincipalType, ResourceType } from '@lorehelm/data-provider';
import type { WorkflowIdentity } from '@lorehelm/data-provider';
import { tenantAdministratorScope } from '~/authorization/administrator';
import { WorkflowError } from './validation';

export const workflowShareBits = {
  view: PermissionBits.VIEW,
  use: PermissionBits.VIEW | PermissionBits.USE,
  edit: PermissionBits.VIEW | PermissionBits.USE | PermissionBits.EDIT,
};
export async function workflowAccess(
  mongoose: typeof import('mongoose'),
  actor: WorkflowIdentity,
  workflowId: string,
  required = PermissionBits.VIEW,
) {
  if (!actor.tenantId || !actor.userId) throw new WorkflowError('WORKFLOW_IDENTITY_REQUIRED', 403);
  const draft = await createWorkflowModels(mongoose)
    .Draft.findOne({ tenantId: actor.tenantId, workflowId })
    .lean();
  if (!draft || draft.deletionStartedAt) throw new WorkflowError('WORKFLOW_NOT_FOUND', 404);
  if (draft.ownerUserId === actor.userId) return { draft, bits: 31, manage: true };
  const platformOwned = (await getRoleLabelExcludedIds(mongoose)).some(
    (id) => String(id) === draft.ownerUserId,
  );
  if (
    !platformOwned &&
    (await tenantAdministratorScope(mongoose, actor.userId, actor.role)) === actor.tenantId
  )
    return { draft, bits: 31, manage: true };
  if (!mongoose.isValidObjectId(actor.userId) || !mongoose.models.AclEntry)
    throw new WorkflowError('WORKFLOW_NOT_FOUND', 404);
  const rows = await mongoose.models.AclEntry.find({
    tenantId: actor.tenantId,
    resourceType: ResourceType.WORKFLOW,
    resourceId: draft._id,
    principalType: PrincipalType.USER,
    principalId: new mongoose.Types.ObjectId(actor.userId),
    $or: [
      { expiredAt: { $exists: false } },
      { expiredAt: null },
      { expiredAt: { $gt: new Date() } },
    ],
  })
    .select('permBits')
    .lean<Array<{ permBits: number }>>();
  if (!rows.length) throw new WorkflowError('WORKFLOW_NOT_FOUND', 404);
  const granted = rows.reduce((result, row) => result | row.permBits, 0);
  const bits = platformOwned ? granted & workflowShareBits.use : granted;
  if ((bits & required) !== required) throw new WorkflowError('WORKFLOW_FORBIDDEN', 403);
  return { draft, bits, manage: false };
}
export async function workflowVersionAccess(
  mongoose: typeof import('mongoose'),
  actor: WorkflowIdentity,
  versionId: string,
) {
  const version = await createWorkflowModels(mongoose)
    .Version.findOne({ tenantId: actor.tenantId, versionId })
    .lean();
  if (!version) throw new WorkflowError('WORKFLOW_VERSION_NOT_FOUND', 404);
  if (!version.purpose || version.purpose === 'release') {
    const draft = await createWorkflowModels(mongoose)
      .Draft.findOne({ tenantId: actor.tenantId, workflowId: version.workflowId })
      .select('deletionStartedAt')
      .lean();
    if (!draft || draft.deletionStartedAt) throw new WorkflowError('WORKFLOW_NOT_FOUND', 404);
  }
  if (version.ownerUserId !== actor.userId) {
    if (version.purpose && version.purpose !== 'release')
      throw new WorkflowError('WORKFLOW_VERSION_NOT_FOUND', 404);
    await workflowAccess(mongoose, actor, version.workflowId, PermissionBits.USE);
  }
  return version;
}
