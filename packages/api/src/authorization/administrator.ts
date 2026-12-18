import { Types } from 'mongoose';
import { PermissionBits, SystemRoles } from '@lorehelm/data-provider';
import {
  createMethods,
  getRoleLabelExcludedIds,
  SYSTEM_TENANT_ID,
  tenantStorage,
} from '@lorehelm/data-schemas';
import type { IAgent, IUser, TenantContext } from '@lorehelm/data-schemas';
import type { Model } from 'mongoose';

type Database = typeof import('mongoose');

export const tenantAgentAdministratorPermissions: number =
  PermissionBits.VIEW | PermissionBits.DELETE | PermissionBits.SHARE;
export const agentCreatorPermissions: number =
  PermissionBits.VIEW | PermissionBits.EDIT | PermissionBits.DELETE;

export async function isOfficialResourceAuthor(
  mongoose: Database,
  userId: string,
  tenantId: string | undefined,
): Promise<boolean> {
  const context = tenantStorage.getStore();
  if (!tenantId || context?.tenantId !== tenantId || !Types.ObjectId.isValid(userId)) return false;
  let checks = officialAuthors.get(context);
  if (!checks) {
    checks = new Map();
    officialAuthors.set(context, checks);
  }
  let check = checks.get(userId);
  if (!check) {
    check = Promise.all([
      createMethods(mongoose).getPlatformAdminUserIds([userId]),
      (mongoose.models.User as Model<IUser>).exists({ _id: userId, tenantId }),
    ]).then(([platformIds, account]) => account != null && platformIds.includes(userId));
    checks.set(userId, check);
  }
  return await check;
}

const officialAuthors = new WeakMap<TenantContext, Map<string, Promise<boolean>>>();

export async function listOwnOfficialAgentIds(
  mongoose: Database,
  userId: string,
  resourceIds?: (string | Types.ObjectId)[],
): Promise<Types.ObjectId[]> {
  const tenantId = tenantStorage.getStore()?.tenantId;
  if (resourceIds?.length === 0 || !(await isOfficialResourceAuthor(mongoose, userId, tenantId)))
    return [];
  const catalogs = await mongoose.models.AgentCatalog.distinct('_id', {
    createdBy: userId,
    status: 'ACTIVE',
  });
  return await (mongoose.models.Agent as Model<IAgent>).distinct('_id', {
    tenantId,
    ...(resourceIds && { _id: { $in: resourceIds } }),
    sourceType: 'PLATFORM_MANAGED',
    catalogId: { $in: catalogs },
  });
}

export async function listEditableAgentIds(
  mongoose: Database,
  userId: string,
  resourceIds?: (string | Types.ObjectId)[],
): Promise<Types.ObjectId[]> {
  const tenantId = tenantStorage.getStore()?.tenantId;
  if (!tenantId || tenantId === SYSTEM_TENANT_ID || !Types.ObjectId.isValid(userId)) return [];
  const ids = resourceIds?.filter((id) => Types.ObjectId.isValid(id));
  if (ids?.length === 0) return [];
  return await (mongoose.models.Agent as Model<IAgent>).distinct('_id', {
    ...(ids && { _id: { $in: ids } }),
    tenantId,
    author: userId,
    sourceType: { $ne: 'PLATFORM_MANAGED' },
  });
}

export async function listOtherPlatformAuthoredAgentIds(
  mongoose: Database,
  userId: string,
  resourceIds: (string | Types.ObjectId)[],
): Promise<Types.ObjectId[]> {
  const tenantId = tenantStorage.getStore()?.tenantId;
  if (!tenantId || tenantId === SYSTEM_TENANT_ID || resourceIds.length === 0) return [];
  const authors = (await getRoleLabelExcludedIds(mongoose)).filter((id) => String(id) !== userId);
  if (!authors.length) return [];
  const agents = mongoose.models.Agent as Model<IAgent>;
  return await agents.distinct('_id', {
    _id: { $in: resourceIds },
    tenantId,
    author: { $in: authors },
  });
}

const requestAdministrators = new WeakMap<TenantContext, Promise<string | undefined>>();
const tenantOwners = new WeakMap<TenantContext, Promise<string | undefined>>();

export async function tenantAdministratorScope(
  mongoose: Database,
  userId: string | Types.ObjectId,
  role?: string,
): Promise<string | undefined> {
  const context = tenantStorage.getStore();
  const tenantId = context?.tenantId;
  const id = String(userId);
  if (
    !context ||
    !tenantId ||
    tenantId === SYSTEM_TENANT_ID ||
    context.userId !== id ||
    context.integrationExecution ||
    (role !== undefined && role !== SystemRoles.ADMIN) ||
    !Types.ObjectId.isValid(id)
  ) {
    return undefined;
  }

  let pending = requestAdministrators.get(context);
  if (!pending) {
    pending = findTenantResourceOwner(mongoose, tenantId).then((owner) =>
      owner === id ? tenantId : undefined,
    );
    requestAdministrators.set(context, pending);
  }
  return pending;
}

/** Resolve the designated enterprise account, including tenants created before the slot existed. */
export async function findTenantResourceOwner(
  mongoose: Database,
  tenantId: string,
): Promise<string | undefined> {
  const context = tenantStorage.getStore();
  if (!context || context.tenantId !== tenantId || tenantId === SYSTEM_TENANT_ID) return undefined;
  let pending = tenantOwners.get(context);
  if (!pending) {
    pending = resolveAdministrator(mongoose, tenantId);
    tenantOwners.set(context, pending);
  }
  return pending;
}

async function resolveAdministrator(
  mongoose: Database,
  tenantId: string,
): Promise<string | undefined> {
  const users = mongoose.models.User as Model<IUser>;
  const admins = await users
    .find({ tenantId, role: SystemRoles.ADMIN })
    .select('_id +tenantAdminSlot')
    .lean<Array<Pick<IUser, '_id' | 'tenantAdminSlot'>>>();
  const platformIds = new Set(
    await createMethods(mongoose).getPlatformAdminUserIds(admins.map(({ _id }) => String(_id))),
  );
  const tenantAdmins = admins.filter(({ _id }) => !platformIds.has(String(_id)));
  const slots = tenantAdmins.filter(({ tenantAdminSlot }) => tenantAdminSlot === true);
  const designated = slots.length === 1 ? slots[0] : undefined;
  const admin = designated ?? (tenantAdmins.length === 1 ? tenantAdmins[0] : undefined);
  return admin && String(admin._id);
}

export async function filterVisibleAgentIds(
  mongoose: Database,
  userId: string | undefined,
  resourceIds: (string | Types.ObjectId)[],
): Promise<Types.ObjectId[]> {
  const tenantId = tenantStorage.getStore()?.tenantId;
  const ids = resourceIds.filter((id) => Types.ObjectId.isValid(id));
  if (!tenantId || !ids.length) return [];
  const owner = await findTenantResourceOwner(mongoose, tenantId);
  return await (mongoose.models.Agent as Model<IAgent>).distinct('_id', {
    tenantId,
    _id: { $in: ids },
    $or: [
      { sourceType: 'PLATFORM_MANAGED' },
      ...(userId && Types.ObjectId.isValid(userId) ? [{ author: userId }] : []),
      ...(owner ? [{ author: owner, sourceType: { $in: ['TENANT_MANAGED', null] } }] : []),
    ],
  });
}

export async function listAdministrableAgentIds(
  mongoose: Database,
  userId: string | Types.ObjectId,
  role?: string,
  resourceIds?: (string | Types.ObjectId)[],
): Promise<Types.ObjectId[]> {
  const tenantId = await tenantAdministratorScope(mongoose, userId, role);
  if (!tenantId || resourceIds?.some((id) => !Types.ObjectId.isValid(id))) return [];
  const agents = mongoose.models.Agent as Model<IAgent>;
  return await agents.distinct('_id', {
    tenantId,
    sourceType: { $in: ['TENANT_MANAGED', null] },
    author: userId,
    ...(resourceIds && { _id: { $in: resourceIds } }),
  });
}
