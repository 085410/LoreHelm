import { PrincipalType } from '@lorehelm/data-provider';
import { Types } from 'mongoose';
import type { ClientSession, FilterQuery, Model } from 'mongoose';
import type { IGroup, ISystemGrant, IUser } from '~/types';
import { PlatformAdminAnchorCapability } from '~/admin/capabilities';

export const ROLE_LABEL_UNIQUE_INDEX = {
  key: { tenantId: 1, roleLabelKey: 1 } as const,
  options: {
    unique: true,
    partialFilterExpression: { roleLabelKey: { $type: 'string' } },
  },
};

export type RoleLabelNode = Pick<IGroup, '_id' | 'tenantRoleLabel' | 'roleLabelParentId'>;

export function roleLabelChain<T extends RoleLabelNode>(
  labels: ReadonlyMap<string, T>,
  labelId?: Types.ObjectId | null,
  defaultLabel?: T,
): T[] {
  const assigned = labelId ? labels.get(String(labelId)) : undefined;
  if (assigned?.tenantRoleLabel !== 'custom') return defaultLabel ? [defaultLabel] : [];
  const chain: T[] = [assigned];
  const seen = new Set([String(assigned._id)]);
  let parentId = assigned.roleLabelParentId;
  while (parentId) {
    const key = String(parentId);
    const parent = labels.get(key);
    if (seen.has(key) || parent?.tenantRoleLabel !== 'custom') return [assigned];
    chain.push(parent);
    seen.add(key);
    parentId = parent.roleLabelParentId;
  }
  return chain;
}

export function roleLabelMemberScope(
  labels: ReadonlyMap<string, RoleLabelNode>,
  label: RoleLabelNode,
): FilterQuery<IUser>['tenantRoleLabelId'] {
  if (label.tenantRoleLabel === 'default') {
    return {
      $nin: [...labels.values()]
        .filter((node) => node.tenantRoleLabel === 'custom')
        .map((node) => node._id),
    };
  }
  const labelId = String(label._id);
  return {
    $in: [...labels.values()]
      .filter((node) => roleLabelChain(labels, node._id).some(({ _id }) => String(_id) === labelId))
      .map(({ _id }) => _id),
  };
}

export async function getRoleLabelExcludedIds(
  mongoose: typeof import('mongoose'),
  session?: ClientSession,
): Promise<Types.ObjectId[]> {
  const grants = mongoose.models.SystemGrant as Model<ISystemGrant>;
  const ids = grants
    ? await grants
        .find({
          principalType: PrincipalType.USER,
          capability: PlatformAdminAnchorCapability,
          tenantId: { $exists: false },
        })
        .select('principalId -_id')
        .session(session ?? null)
        .lean<Array<Pick<ISystemGrant, 'principalId'>>>()
    : [];
  return ids.flatMap(({ principalId }) => {
    const id = String(principalId);
    return Types.ObjectId.isValid(id) ? [new Types.ObjectId(id)] : [];
  });
}
