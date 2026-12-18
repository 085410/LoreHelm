import { Types } from 'mongoose';
import { PrincipalType, SystemRoles } from '@lorehelm/data-provider';
import {
  getRoleLabelExcludedIds,
  getTenantId,
  logger,
  roleLabelChain,
  roleLabelMemberScope,
  ROLE_LABEL_UNIQUE_INDEX,
} from '@lorehelm/data-schemas';
import type { FilterQuery, Model } from 'mongoose';
import type { IAclEntry, IGroup, IUser } from '@lorehelm/data-schemas';
import type { TTenantRoleLabel } from '@lorehelm/data-provider';
import type { Response } from 'express';
import type { ServerRequest } from '~/types/http';
import { parsePagination } from './pagination';

const DEFAULT_KEY = 'default';
const MAX_LABEL_DEPTH = 8;
const roleLabels = { $in: ['default', 'custom'] };

class RoleLabelError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
  }
}

function labelName(value: unknown): { name: string; key: string } {
  const name = typeof value === 'string' ? value.normalize('NFKC').trim() : '';
  const key = name.toLowerCase();
  if (!name || name.length > 40 || key === DEFAULT_KEY || name === '默认') {
    throw new RoleLabelError(400, 'INVALID_ROLE_LABEL_NAME');
  }
  return { name, key };
}

function objectId(value: unknown): Types.ObjectId {
  if (typeof value !== 'string' || !/^[a-f\d]{24}$/i.test(value)) {
    throw new RoleLabelError(404, 'ROLE_LABEL_TARGET_NOT_FOUND');
  }
  return new Types.ObjectId(value);
}

function mapLabel(
  group: Pick<IGroup, '_id' | 'name' | 'tenantRoleLabel' | 'roleLabelParentId'>,
): TTenantRoleLabel {
  return {
    id: String(group._id),
    name: group.name,
    isDefault: group.tenantRoleLabel === 'default',
    ...(group.roleLabelParentId && { parentId: String(group.roleLabelParentId) }),
  };
}

type LabelRequest = ServerRequest<
  { name?: unknown; labelId?: unknown; parentId?: unknown },
  { labelId?: string; userId?: string }
>;
type Handler = (req: LabelRequest, res: Response) => Promise<Response>;

export function createTenantRoleLabelHandlers(mongoose: typeof import('mongoose')): {
  list: Handler;
  members: Handler;
  create: Handler;
  rename: Handler;
  remove: Handler;
  assign: Handler;
} {
  const groups = () => mongoose.models.Group as Model<IGroup>;
  const users = () => mongoose.models.User as Model<IUser>;
  const acls = () => mongoose.models.AclEntry as Model<IAclEntry>;
  let indexReady: Promise<string> | undefined;
  const ensureIndex = () => {
    indexReady ??= groups()
      .collection.createIndex(ROLE_LABEL_UNIQUE_INDEX.key, ROLE_LABEL_UNIQUE_INDEX.options)
      .catch((error: unknown) => {
        indexReady = undefined;
        throw error;
      });
    return indexReady;
  };
  const memberFilter = async (tenantId: string): Promise<FilterQuery<IUser>> => ({
    tenantId,
    role: { $ne: SystemRoles.ADMIN },
    _id: { $nin: await getRoleLabelExcludedIds(mongoose) },
  });

  const handle =
    (fn: (tenantId: string, req: LabelRequest, res: Response) => Promise<Response>): Handler =>
    async (req, res) => {
      const tenantId = req.user?.tenantId;
      if (!req.user?.id || !tenantId || tenantId !== getTenantId()) {
        return res.status(403).json({ code: 'TENANT_CONTEXT_REQUIRED' });
      }
      try {
        res.setHeader('Cache-Control', 'private, no-store');
        return await fn(tenantId, req, res);
      } catch (error) {
        if (error instanceof RoleLabelError)
          return res.status(error.status).json({ code: error.code });
        if ((error as { code?: number }).code === 11000) {
          return res.status(409).json({ code: 'ROLE_LABEL_NAME_EXISTS' });
        }
        logger.error('[tenant role labels] Request failed', error);
        return res.status(500).json({ code: 'ROLE_LABEL_REQUEST_FAILED' });
      }
    };

  async function ensureDefault(tenantId: string): Promise<void> {
    await ensureIndex();
    const filter = { tenantId, roleLabelKey: DEFAULT_KEY };
    if (await groups().exists(filter)) return;
    try {
      await groups().create({
        ...filter,
        source: 'local',
        tenantRoleLabel: 'default',
        name: 'Default',
      });
    } catch (error) {
      if ((error as { code?: number }).code !== 11000) throw error;
    }
  }

  const findLabel = async (tenantId: string, id: unknown) => {
    const label = await groups()
      .findOne({ _id: objectId(id), tenantId, tenantRoleLabel: roleLabels })
      .select('_id name tenantRoleLabel roleLabelParentId roleLabelChildRevision')
      .lean<IGroup>();
    if (!label) throw new RoleLabelError(404, 'ROLE_LABEL_TARGET_NOT_FOUND');
    return label;
  };

  return {
    list: handle(async (tenantId, _req, res) => {
      await ensureDefault(tenantId);
      const labels = await groups()
        .find({ tenantId, tenantRoleLabel: roleLabels })
        .select('_id name tenantRoleLabel roleLabelParentId')
        .sort({ tenantRoleLabel: -1, name: 1, _id: 1 })
        .lean<IGroup[]>();
      const customIds = labels
        .filter((label) => label.tenantRoleLabel === 'custom')
        .map(({ _id }) => _id);
      const assignments = await users()
        .find({ ...(await memberFilter(tenantId)), tenantRoleLabelId: { $in: customIds } })
        .select('_id +tenantRoleLabelId')
        .lean<IUser[]>();
      return res.json({
        labels: labels.map(mapLabel),
        memberLabels: Object.fromEntries(
          assignments.map((user) => [String(user._id), String(user.tenantRoleLabelId)]),
        ),
      });
    }),
    members: handle(async (tenantId, req, res) => {
      const label = await findLabel(tenantId, req.params.labelId);
      const filter = await memberFilter(tenantId);
      const labels = await groups()
        .find({ tenantId, tenantRoleLabel: roleLabels })
        .select('_id tenantRoleLabel roleLabelParentId')
        .lean<IGroup[]>();
      const byId = new Map(labels.map((node) => [String(node._id), node]));
      filter.tenantRoleLabelId = roleLabelMemberScope(byId, label);
      const search = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 100) : '';
      if (search) {
        const match = new RegExp(search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
        filter.$or = [{ name: match }, { username: match }];
      }
      const { offset, limit } = parsePagination(req.query as { limit?: string; offset?: string });
      const [members, total] = await Promise.all([
        users()
          .find(filter)
          .select('_id name username +tenantRoleLabelId')
          .sort({ name: 1, _id: 1 })
          .skip(offset)
          .limit(limit)
          .lean<IUser[]>(),
        users().countDocuments(filter),
      ]);
      return res.json({
        members: members.map((user) => ({
          id: String(user._id),
          name: user.name || user.username || '',
          ...(user.tenantRoleLabelId &&
            byId.has(String(user.tenantRoleLabelId)) && {
              labelId: String(user.tenantRoleLabelId),
            }),
        })),
        total,
      });
    }),
    create: handle(async (tenantId, req, res) => {
      const { name, key } = labelName(req.body?.name);
      await ensureIndex();
      const parent =
        req.body?.parentId == null ? null : await findLabel(tenantId, req.body.parentId);
      if (parent && parent.tenantRoleLabel !== 'custom') {
        throw new RoleLabelError(400, 'INVALID_ROLE_LABEL_PARENT');
      }
      if (parent) {
        const customLabels = await groups()
          .find({ tenantId, tenantRoleLabel: 'custom' })
          .select('_id tenantRoleLabel roleLabelParentId')
          .lean<IGroup[]>();
        const byId = new Map(customLabels.map((node) => [String(node._id), node]));
        const chain = roleLabelChain(byId, parent._id);
        if (!chain.length || chain.at(-1)?.roleLabelParentId) {
          throw new RoleLabelError(409, 'ROLE_LABEL_PARENT_CHANGED');
        }
        if (chain.length >= MAX_LABEL_DEPTH) {
          throw new RoleLabelError(409, 'ROLE_LABEL_MAX_DEPTH');
        }
      }
      const label = await groups().create({
        tenantId,
        name,
        source: 'local',
        tenantRoleLabel: 'custom',
        roleLabelKey: key,
        ...(parent && { roleLabelParentId: parent._id }),
      });
      if (parent) {
        const result = await groups().updateOne(
          { _id: parent._id, tenantId, tenantRoleLabel: 'custom' },
          { $inc: { roleLabelChildRevision: 1 } },
        );
        if (!result.matchedCount) {
          await groups().deleteOne({ _id: label._id, tenantId });
          throw new RoleLabelError(409, 'ROLE_LABEL_PARENT_CHANGED');
        }
      }
      return res.status(201).json(mapLabel(label));
    }),
    rename: handle(async (tenantId, req, res) => {
      const { name, key } = labelName(req.body?.name);
      await ensureIndex();
      const label = await groups()
        .findOneAndUpdate(
          {
            tenantId,
            _id: objectId(req.params.labelId),
            tenantRoleLabel: 'custom',
          },
          { $set: { name, roleLabelKey: key } },
          { new: true },
        )
        .lean<IGroup>();
      if (!label) throw new RoleLabelError(404, 'ROLE_LABEL_TARGET_NOT_FOUND');
      return res.json(mapLabel(label));
    }),
    remove: handle(async (tenantId, req, res) => {
      const current = await findLabel(tenantId, req.params.labelId);
      const id = current._id;
      if (current.tenantRoleLabel !== 'custom') {
        throw new RoleLabelError(404, 'ROLE_LABEL_TARGET_NOT_FOUND');
      }
      if (await groups().exists({ tenantId, tenantRoleLabel: 'custom', roleLabelParentId: id })) {
        throw new RoleLabelError(409, 'ROLE_LABEL_HAS_CHILDREN');
      }
      const label = await groups().findOneAndDelete({
        tenantId,
        _id: id,
        tenantRoleLabel: 'custom',
        roleLabelChildRevision: current.roleLabelChildRevision ?? { $exists: false },
      });
      if (!label) throw new RoleLabelError(409, 'ROLE_LABEL_PARENT_CHANGED');
      await Promise.all([
        acls().deleteMany({ tenantId, principalType: PrincipalType.GROUP, principalId: id }),
        users().updateMany(
          { tenantId, tenantRoleLabelId: id },
          { $unset: { tenantRoleLabelId: '' } },
        ),
      ]);
      return res.json({ success: true });
    }),
    assign: handle(async (tenantId, req, res) => {
      const label = await findLabel(tenantId, req.body?.labelId);
      const result = await users().updateOne(
        {
          ...(await memberFilter(tenantId)),
          $and: [{ _id: objectId(req.params.userId) }],
        },
        label.tenantRoleLabel === 'default'
          ? { $unset: { tenantRoleLabelId: '' } }
          : { $set: { tenantRoleLabelId: label._id } },
      );
      if (!result.matchedCount) throw new RoleLabelError(404, 'ROLE_LABEL_TARGET_NOT_FOUND');
      return res.json({ success: true });
    }),
  };
}
