import type { Model } from 'mongoose';
import { SYSTEM_TENANT_ID } from '~/config/tenantContext';
import type {
  CreateTenantData,
  ITenant,
  LorePierBinding,
  TenantOntology,
  TenantStatus,
} from '~/types';

const DEFAULT_TENANT_LIMIT = 50;
const MAX_TENANT_LIMIT = 200;

export async function deletedTenantIds(mongoose: typeof import('mongoose')): Promise<string[]> {
  const Tenant = mongoose.models.Tenant as Model<ITenant>;
  return await Tenant.distinct('_id', { deletedAt: { $ne: null } });
}

export async function isTenantDeleted(
  mongoose: typeof import('mongoose'),
  tenantId: string | undefined,
): Promise<boolean> {
  if (!tenantId) return false;
  const Tenant = mongoose.models.Tenant as Model<ITenant>;
  return Boolean(await Tenant.exists({ _id: tenantId, deletedAt: { $ne: null } }));
}

export type TenantMethods = {
  findTenantById: (tenantId: string) => Promise<ITenant | null>;
  findTenantBySlug: (slug: string) => Promise<ITenant | null>;
  findInitialAdminEnvelope: (tenantId: string) => Promise<string | undefined>;
  createTenant: (data: CreateTenantData) => Promise<ITenant>;
  updateTenantStatus: (tenantId: string, status: TenantStatus) => Promise<ITenant | null>;
  updateTenantProfile: (
    tenantId: string,
    profile: { name: string; avatar?: string },
  ) => Promise<ITenant | null>;
  deleteDisabledTenant: (tenantId: string) => Promise<boolean>;
  listTenants: (options?: {
    limit?: number;
    offset?: number;
    includeDeleted?: boolean;
  }) => Promise<ITenant[]>;
  findLorePierBindings: (tenantIds: string[]) => Promise<Pick<ITenant, '_id' | 'LorePier'>[]>;
  claimLorePierBinding: (
    tenantId: string,
    binding: LorePierBinding,
    resume: boolean,
  ) => Promise<boolean>;
  updateLorePierBinding: (
    tenantId: string,
    leaseId: string,
    binding: LorePierBinding | null,
  ) => Promise<boolean>;
  findTenantOntology: (
    tenantId: string,
  ) => Promise<Pick<ITenant, '_id' | 'LorePier' | 'ontology'> | null>;
  saveTenantOntology: (
    tenantId: string,
    revision: number,
    entries: TenantOntology['entries'],
  ) => Promise<boolean>;
};

export function createTenantMethods(mongoose: typeof import('mongoose')): TenantMethods {
  const Tenant = mongoose.models.Tenant as Model<ITenant>;
  let indexes: Promise<void> | undefined;

  async function findTenantById(tenantId: string): Promise<ITenant | null> {
    return await Tenant.findOne({ _id: tenantId, deletedAt: null }).lean<ITenant>();
  }

  async function findTenantBySlug(slug: string): Promise<ITenant | null> {
    return await Tenant.findOne({ slug: slug.trim().toLowerCase() }).lean<ITenant>();
  }

  async function createTenant(data: CreateTenantData): Promise<ITenant> {
    await Tenant.createIndexes();
    const tenant = await Tenant.create(data);
    const result = tenant.toObject() as ITenant;
    delete result.initialAdminEnvelope;
    return result;
  }

  async function findInitialAdminEnvelope(tenantId: string): Promise<string | undefined> {
    const tenant = await Tenant.findOne({ _id: tenantId, deletedAt: null })
      .select('initialAdminEnvelope')
      .lean<Pick<ITenant, 'initialAdminEnvelope'>>();
    return tenant?.initialAdminEnvelope;
  }

  async function updateTenantStatus(
    tenantId: string,
    status: TenantStatus,
  ): Promise<ITenant | null> {
    return await Tenant.findOneAndUpdate(
      { _id: tenantId, deletedAt: null },
      { $set: { status } },
      { new: true },
    ).lean<ITenant>();
  }

  async function updateTenantProfile(
    tenantId: string,
    profile: { name: string; avatar?: string },
  ): Promise<ITenant | null> {
    return await Tenant.findOneAndUpdate(
      { _id: tenantId, deletedAt: null },
      profile.avatar
        ? { $set: { name: profile.name, avatar: profile.avatar } }
        : { $set: { name: profile.name }, $unset: { avatar: 1 } },
      { new: true, runValidators: true },
    )
      .select('_id slug name avatar status createdAt updatedAt')
      .lean<ITenant>();
  }

  async function deleteDisabledTenant(tenantId: string): Promise<boolean> {
    if (tenantId === SYSTEM_TENANT_ID) return false;
    const now = new Date();
    const result = await Tenant.updateOne(
      { _id: tenantId, slug: { $ne: 'lorehelm' }, status: 'DISABLED', deletionDueAt: null },
      [
        {
          $set: {
            deletedAt: { $ifNull: ['$deletedAt', now] },
            deletionDueAt: now,
            deletionFailed: false,
          },
        },
      ],
    );
    return result.modifiedCount === 1;
  }

  async function listTenants(options?: {
    limit?: number;
    offset?: number;
    includeDeleted?: boolean;
  }): Promise<ITenant[]> {
    const limit = Math.min(MAX_TENANT_LIMIT, Math.max(1, options?.limit ?? DEFAULT_TENANT_LIMIT));
    const offset = Math.max(0, options?.offset ?? 0);
    return await Tenant.find(options?.includeDeleted ? {} : { deletedAt: null })
      .select(options?.includeDeleted ? '+deletionDueAt' : '-deletedAt -deletionFailed')
      .sort({ createdAt: -1 })
      .skip(offset)
      .limit(limit)
      .lean<ITenant[]>();
  }

  async function findLorePierBindings(tenantIds: string[]) {
    return await Tenant.find({ _id: { $in: tenantIds }, LorePier: { $exists: true } })
      .select({ _id: 1, LorePier: 1 })
      .lean<Pick<ITenant, '_id' | 'LorePier'>[]>();
  }

  async function claimLorePierBinding(tenantId: string, binding: LorePierBinding, resume: boolean) {
    indexes ??= Tenant.createIndexes().catch((error: unknown) => {
      indexes = undefined;
      throw error;
    });
    await indexes;
    const result = await Tenant.updateOne(
      {
        _id: tenantId,
        status: 'ACTIVE',
        'LorePier.openedAt': { $exists: false },
        ...(resume
          ? {
              'LorePier.operationId': binding.operationId,
              $or: [
                { 'LorePier.leaseUntil': { $exists: false } },
                { 'LorePier.leaseUntil': { $lte: new Date() } },
              ],
            }
          : { LorePier: { $exists: false } }),
      },
      resume
        ? { $set: { 'LorePier.leaseId': binding.leaseId, 'LorePier.leaseUntil': binding.leaseUntil } }
        : { $set: { LorePier: binding } },
    );
    return result.matchedCount === 1;
  }

  async function updateLorePierBinding(
    tenantId: string,
    leaseId: string,
    binding: LorePierBinding | null,
  ) {
    const result = await Tenant.updateOne(
      { _id: tenantId, status: 'ACTIVE', 'LorePier.leaseId': leaseId },
      binding ? { $set: { LorePier: binding } } : { $unset: { LorePier: 1 } },
    );
    return result.matchedCount === 1;
  }

  async function findTenantOntology(tenantId: string) {
    return await Tenant.findOne({ _id: tenantId, status: 'ACTIVE' })
      .select({ _id: 1, LorePier: 1, ontology: 1 })
      .lean<Pick<ITenant, '_id' | 'LorePier' | 'ontology'>>();
  }

  async function saveTenantOntology(
    tenantId: string,
    revision: number,
    entries: TenantOntology['entries'],
  ) {
    const updated = await Tenant.updateOne(
      {
        _id: tenantId,
        status: 'ACTIVE',
        ...(revision === 0
          ? { 'ontology.revision': { $exists: false } }
          : { 'ontology.revision': revision }),
      },
      { $set: { ontology: { revision: revision + 1, entries } } },
    );
    return updated.modifiedCount === 1;
  }

  return {
    findTenantById,
    findTenantBySlug,
    findInitialAdminEnvelope,
    createTenant,
    updateTenantStatus,
    updateTenantProfile,
    deleteDisabledTenant,
    listTenants,
    findLorePierBindings,
    claimLorePierBinding,
    updateLorePierBinding,
    findTenantOntology,
    saveTenantOntology,
  };
}
