import { SystemRoles } from '@lorehelm/data-provider';
import { logger, isValidObjectIdString } from '@lorehelm/data-schemas';
import type { IUser, AdminUserSearchResult, UserDeleteResult } from '@lorehelm/data-schemas';
import type {
  TTenantUser,
  TCreateTenantUserRequest,
  TUpdateTenantUserLifecycleRequest,
} from '@lorehelm/data-provider';
import type { FilterQuery } from 'mongoose';
import type { Response } from 'express';
import type { ServerRequest } from '~/types/http';
import { parsePagination } from './pagination';
import {
  accountValidityFields,
  isAccountValidityHours,
  queueAccountDeletion,
  updateAccountLifecycle,
} from './lifecycle';

const MAX_SEARCH_LENGTH = 200;
const DEFAULT_TENANT_USER_AVATAR = '/assets/default-user-avatar.jpg';

const USER_LIST_FIELDS =
  '_id name username email avatar role provider createdAt updatedAt accountExpiresAt suspendedAt accountDeletionStartedAt';
const USER_MANAGEMENT_FIELDS = `${USER_LIST_FIELDS} tenantId`;

type RegistrationResult = {
  status: number;
  message: string;
  userId?: string;
};

type UpdateLifecycleBody = Omit<TUpdateTenantUserLifecycleRequest, 'userId'>;

function getTenantId(req: Pick<ServerRequest, 'user'>): string | null {
  const tenantId = req.user?.tenantId;
  return typeof tenantId === 'string' && tenantId.trim() ? tenantId : null;
}

function getTenantFilter(req: ServerRequest): FilterQuery<IUser> {
  const tenantId = getTenantId(req);
  return tenantId ? { tenantId } : {};
}

function mapUser(user: IUser, isPlatformAdmin = false): TTenantUser {
  return {
    id: user._id?.toString() ?? '',
    name: user.name ?? '',
    username: user.username ?? '',
    email: user.email ?? '',
    avatar: user.avatar ?? '',
    role: user.role === SystemRoles.ADMIN ? SystemRoles.ADMIN : SystemRoles.USER,
    isPlatformAdmin,
    expiresAt: user.accountExpiresAt?.toISOString() ?? null,
    suspendedAt: user.suspendedAt?.toISOString() ?? null,
    deletionPending: Boolean(user.accountDeletionStartedAt),
    provider: user.provider ?? 'local',
    createdAt: user.createdAt?.toISOString(),
    updatedAt: user.updatedAt?.toISOString(),
  };
}

export interface AdminUsersDeps {
  getPlatformAdminUserIds: (userIds: string[]) => Promise<string[]>;
  findUsers: (
    searchCriteria: FilterQuery<IUser>,
    fieldsToSelect?: string | string[] | null,
    options?: { limit?: number; offset?: number; sort?: Record<string, 1 | -1> },
  ) => Promise<IUser[]>;
  countUsers: (filter?: FilterQuery<IUser>) => Promise<number>;
  registerUser: (
    user: TCreateTenantUserRequest,
    additionalData?: Partial<IUser>,
  ) => Promise<RegistrationResult>;
  deleteUserById: (userId: string) => Promise<UserDeleteResult>;
}

export function createAdminUsersHandlers(deps: AdminUsersDeps): {
  listUsers: (req: ServerRequest, res: Response) => Promise<Response>;
  searchUsers: (req: ServerRequest, res: Response) => Promise<Response>;
  createUser: (req: ServerRequest<TCreateTenantUserRequest>, res: Response) => Promise<Response>;
  updateLifecycle: (req: ServerRequest<UpdateLifecycleBody>, res: Response) => Promise<Response>;
  deleteUser: (req: ServerRequest, res: Response) => Promise<Response>;
} {
  const { getPlatformAdminUserIds, findUsers, countUsers, registerUser, deleteUserById } = deps;

  async function listUsersHandler(req: ServerRequest, res: Response) {
    try {
      const { limit, offset } = parsePagination(req.query);
      const tenantFilter = getTenantFilter(req);
      const [users, total] = await Promise.all([
        findUsers(tenantFilter, USER_LIST_FIELDS, {
          limit,
          offset,
          sort: { createdAt: -1 },
        }),
        countUsers(tenantFilter),
      ]);

      const platformAdmins = new Set(
        await getPlatformAdminUserIds(users.map((user) => String(user._id))),
      );
      const mapped = users.map((user) => mapUser(user, platformAdmins.has(String(user._id))));

      return res.status(200).json({ users: mapped, total, limit, offset });
    } catch (error) {
      logger.error('[adminUsers] listUsers error:', error);
      return res.status(500).json({ error: 'Failed to list users' });
    }
  }

  async function searchUsersHandler(req: ServerRequest, res: Response) {
    try {
      const rawQ = req.query.q;
      const rawLimit = req.query.limit;
      const query = typeof rawQ === 'string' ? rawQ : undefined;
      const limitStr = typeof rawLimit === 'string' ? rawLimit : '20';
      const trimmed = query?.trim() ?? '';

      if (!trimmed) {
        return res.status(400).json({ error: 'Query parameter "q" is required' });
      }

      if (trimmed.length < 2) {
        return res.status(400).json({ error: 'Query must be at least 2 characters' });
      }

      if (trimmed.length > MAX_SEARCH_LENGTH) {
        return res
          .status(400)
          .json({ error: `Query must not exceed ${MAX_SEARCH_LENGTH} characters` });
      }

      const searchLimit = Math.min(Math.max(1, parseInt(limitStr, 10) || 20), 50);
      const escaped = trimmed.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const regex = new RegExp(`^${escaped}`, 'i');
      const tenantFilter = getTenantFilter(req);

      const users = await findUsers(
        { ...tenantFilter, $or: [{ name: regex }, { email: regex }, { username: regex }] },
        '_id name email username avatar',
        { limit: searchLimit, sort: { name: 1 } },
      );

      const results: AdminUserSearchResult[] = users.map((u) => ({
        id: u._id?.toString() ?? '',
        name: u.name ?? '',
        email: u.email ?? '',
        username: u.username,
        avatarUrl: u.avatar,
      }));

      return res
        .status(200)
        .json({ users: results, total: results.length, capped: results.length >= searchLimit });
    } catch (error) {
      logger.error('[adminUsers] searchUsers error:', error);
      return res.status(500).json({ error: 'Failed to search users' });
    }
  }

  async function createUserHandler(req: ServerRequest<TCreateTenantUserRequest>, res: Response) {
    let createdUserId: string | undefined;
    try {
      const tenantId = getTenantId(req);
      if (!tenantId) {
        return res.status(403).json({ error: 'Tenant user management requires a tenant context' });
      }

      const email = req.body.email.trim().toLowerCase();
      const callerId = req.user?.id;
      if (callerId && (await getPlatformAdminUserIds([callerId])).includes(callerId)) {
        return res.status(403).json({ error: 'PLATFORM_TENANT_ACCOUNT_CREATION_FORBIDDEN' });
      }
      const role = SystemRoles.USER;
      const { validityHours = null } = req.body;
      if (!isAccountValidityHours(validityHours)) {
        return res.status(400).json({ error: 'Invalid account validity period' });
      }
      const [existingUser] = await findUsers({ tenantId, email }, '_id', { limit: 1 });
      if (existingUser) {
        return res.status(409).json({ error: 'An account with this name already exists' });
      }

      const registration = await registerUser(
        {
          name: req.body.name,
          username: req.body.username,
          email,
          password: req.body.password,
          confirm_password: req.body.confirm_password,
        },
        {
          tenantId,
          role,
          avatar: DEFAULT_TENANT_USER_AVATAR,
          emailVerified: true,
          ...accountValidityFields(validityHours),
        },
      );
      if (registration.status !== 200) {
        return res.status(registration.status).json({ error: registration.message });
      }

      if (!registration.userId) {
        return res.status(500).json({ error: 'Registration did not return a new user ID' });
      }
      createdUserId = registration.userId;
      const [createdUser] = await findUsers(
        { _id: registration.userId, tenantId, email },
        USER_MANAGEMENT_FIELDS,
        {
          limit: 1,
        },
      );
      if (!createdUser || createdUser.tenantId !== tenantId || createdUser.role !== role) {
        logger.error('[adminUsers] created user failed tenant/role verification', {
          tenantId,
          userId: createdUser?._id?.toString(),
          expectedRole: role,
          actualRole: createdUser?.role,
          actualTenantId: createdUser?.tenantId,
        });
        await deleteUserById(createdUserId);
        createdUserId = undefined;
        return res.status(500).json({ error: 'Created user could not be verified' });
      }

      return res.status(201).json({ user: mapUser(createdUser) });
    } catch (error) {
      if (createdUserId) {
        await deleteUserById(createdUserId).catch((cleanupError: Error) =>
          logger.error('[adminUsers] failed to roll back newly created account', cleanupError),
        );
      }
      logger.error('[adminUsers] createUser error:', error);
      return res.status(500).json({ error: 'Failed to create user' });
    }
  }

  async function updateLifecycleHandler(req: ServerRequest<UpdateLifecycleBody>, res: Response) {
    try {
      const tenantId = getTenantId(req);
      if (!tenantId) {
        return res.status(403).json({ error: 'Tenant user management requires a tenant context' });
      }

      const { id } = req.params as { id: string };
      if (!isValidObjectIdString(id)) {
        return res.status(400).json({ error: 'Invalid user ID format' });
      }

      const { validityHours, suspended } = req.body ?? {};
      if (
        (validityHours === undefined && suspended === undefined) ||
        (validityHours !== undefined && !isAccountValidityHours(validityHours)) ||
        (suspended !== undefined && typeof suspended !== 'boolean')
      ) {
        return res.status(400).json({ error: 'Invalid account lifecycle settings' });
      }

      const [targetUser] = await findUsers({ _id: id, tenantId }, '_id tenantId role', {
        limit: 1,
      });
      if (!targetUser) {
        return res.status(404).json({ error: 'User not found' });
      }

      const platformAdmins = await getPlatformAdminUserIds([id]);
      if (
        platformAdmins.includes(id) ||
        targetUser.role === SystemRoles.ADMIN ||
        req.user?.id === id
      ) {
        return res.status(403).json({ error: 'Administrator accounts cannot be modified here' });
      }

      const updatedUser = await updateAccountLifecycle(
        { id, tenantId },
        { validityHours, suspended },
      );
      if (!updatedUser) {
        return res.status(409).json({ error: 'The account has expired or is being deleted' });
      }

      return res.status(200).json({
        user: mapUser(updatedUser),
      });
    } catch (error) {
      logger.error('[adminUsers] updateLifecycle error:', error);
      return res.status(500).json({ error: 'Failed to update account lifecycle' });
    }
  }

  async function deleteUserHandler(req: ServerRequest, res: Response) {
    try {
      const { id } = req.params as { id: string };

      if (!isValidObjectIdString(id)) {
        return res.status(400).json({ error: 'Invalid user ID format' });
      }

      const callerId = req.user?._id?.toString() ?? req.user?.id;
      if (callerId === id) {
        return res.status(403).json({ error: 'Cannot delete your own account' });
      }

      const tenantId = getTenantId(req);
      if (!tenantId) {
        return res.status(403).json({ error: 'Tenant user management requires a tenant context' });
      }
      const [targetUser] = await findUsers(
        { tenantId, _id: id },
        'role suspendedAt accountDeletionStartedAt',
        { limit: 1 },
      );
      if (!targetUser) {
        return res.status(404).json({ error: 'User not found' });
      }
      if (
        targetUser.role === SystemRoles.ADMIN ||
        (await getPlatformAdminUserIds([id])).includes(id)
      ) {
        return res.status(403).json({ error: 'Administrator accounts cannot be deleted here' });
      }
      if (!targetUser.accountDeletionStartedAt && !(await queueAccountDeletion({ id, tenantId }))) {
        return res.status(409).json({ error: 'Suspend the account before deleting it' });
      }
      return res.status(202).json({ message: 'Account deletion scheduled' });
    } catch (error) {
      logger.error('[adminUsers] deleteUser error:', error);
      return res.status(500).json({ error: 'Failed to delete user' });
    }
  }

  return {
    listUsers: listUsersHandler,
    searchUsers: searchUsersHandler,
    createUser: createUserHandler,
    updateLifecycle: updateLifecycleHandler,
    deleteUser: deleteUserHandler,
  };
}
