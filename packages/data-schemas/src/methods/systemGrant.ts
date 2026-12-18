import { PrincipalType, SystemRoles } from '@lorehelm/data-provider';
import type { Types, Model, ClientSession, FilterQuery } from 'mongoose';
import type { SystemCapability } from '~/types/admin';
import type { ISystemGrant } from '~/types';
import {
  SystemCapabilities,
  CapabilityImplications,
  isPlatformOnlyCapability,
  PlatformAdminAnchorCapability,
  PlatformAdminReconcileCapabilities,
} from '~/admin/capabilities';
import { tenantSafeBulkWrite } from '~/utils/tenantBulkWrite';
import { normalizePrincipalId } from '~/utils/principal';
import logger from '~/config/winston';

/**
 * Precomputed reverse map: for each capability, which broader capabilities imply it.
 * Built once at module load so `hasCapabilityForPrincipals` avoids O(N×M) per call.
 */
type BaseSystemCapability = (typeof SystemCapabilities)[keyof typeof SystemCapabilities];
const reverseImplications: Partial<Record<BaseSystemCapability, BaseSystemCapability[]>> = {};
for (const [broad, implied] of Object.entries(CapabilityImplications)) {
  for (const cap of implied as BaseSystemCapability[]) {
    (reverseImplications[cap] ??= []).push(broad as BaseSystemCapability);
  }
}

const baseCapabilityValues = new Set<string>(Object.values(SystemCapabilities));

export type PlatformCapabilityReconcileResult = {
  dryRun: boolean;
  anchor: typeof PlatformAdminAnchorCapability;
  capabilities: SystemCapability[];
  eligible: Array<{
    principalId: string;
    missing: SystemCapability[];
    alreadyHeld: SystemCapability[];
  }>;
  appliedCount: number;
  misstoredAnchorGrants: Array<{
    principalId: string;
    tenantId: string | null;
  }>;
};

/**
 * For a section/assignment capability like `manage:configs:endpoints` or
 * `assign:configs:user`, returns all base capabilities that subsume it:
 * the direct parent (`manage:configs`) plus any that imply the parent
 * via `reverseImplications` (`manage:configs` has no reverse, but
 * `read:configs` is implied by `manage:configs`—so `read:configs:endpoints`
 * is satisfied by holding `manage:configs`).
 */
function getParentCapabilities(capability: string): string[] {
  const lastColon = capability.lastIndexOf(':');
  if (lastColon === -1) {
    return [];
  }
  const parent = capability.slice(0, lastColon);
  if (!baseCapabilityValues.has(parent)) {
    return [];
  }
  const parents = [parent];
  const implied = reverseImplications[parent as keyof typeof reverseImplications];
  if (implied) {
    parents.push(...implied);
  }
  return parents;
}

export function createSystemGrantMethods(mongoose: typeof import('mongoose')): {
  grantCapability: (
    {
      principalType,
      principalId,
      capability,
      tenantId,
      grantedBy,
    }: {
      principalType: PrincipalType;
      principalId: string | Types.ObjectId;
      capability: SystemCapability;
      tenantId?: string;
      grantedBy?: string | Types.ObjectId;
    },
    session?: ClientSession,
  ) => Promise<{ grant: ISystemGrant | null; created: boolean }>;
  seedSystemGrants: () => Promise<void>;
  revokeCapability: (
    {
      principalType,
      principalId,
      capability,
      tenantId,
    }: {
      principalType: PrincipalType;
      principalId: string | Types.ObjectId;
      capability: SystemCapability;
      tenantId?: string;
    },
    session?: ClientSession,
  ) => Promise<{ deletedCount: number }>;
  hasCapabilityForPrincipals: ({
    principals,
    capability,
    tenantId,
  }: {
    principals: Array<{ principalType: PrincipalType; principalId?: string | Types.ObjectId }>;
    capability: SystemCapability;
    tenantId?: string;
  }) => Promise<boolean>;
  hasPlatformCapabilityForPrincipals: ({
    principals,
    capability,
  }: {
    principals: Array<{ principalType: PrincipalType; principalId?: string | Types.ObjectId }>;
    capability: SystemCapability;
  }) => Promise<boolean>;
  getHeldCapabilities: ({
    principals,
    capabilities,
    tenantId,
  }: {
    principals: Array<{ principalType: PrincipalType; principalId?: string | Types.ObjectId }>;
    capabilities: SystemCapability[];
    tenantId?: string;
  }) => Promise<Set<SystemCapability>>;
  getPlatformAdminUserIds: (userIds: string[]) => Promise<string[]>;
  listGrants: (options?: {
    tenantId?: string;
    principalTypes?: PrincipalType[];
    limit?: number;
    offset?: number;
  }) => Promise<ISystemGrant[]>;
  countGrants: (options?: {
    tenantId?: string;
    principalTypes?: PrincipalType[];
  }) => Promise<number>;
  getCapabilitiesForPrincipal: ({
    principalType,
    principalId,
    tenantId,
  }: {
    principalType: PrincipalType;
    principalId: string | Types.ObjectId;
    tenantId?: string;
  }) => Promise<ISystemGrant[]>;
  getCapabilitiesForPrincipals: ({
    principals,
    tenantId,
  }: {
    principals: Array<{ principalType: PrincipalType; principalId: string | Types.ObjectId }>;
    tenantId?: string;
  }) => Promise<ISystemGrant[]>;
  deleteGrantsForPrincipal: (
    principalType: PrincipalType,
    principalId: string | Types.ObjectId,
    options?: { tenantId?: string; session?: ClientSession },
  ) => Promise<ISystemGrant[]>;
  reconcilePlatformCapabilities: (options?: {
    dryRun?: boolean;
  }) => Promise<PlatformCapabilityReconcileResult>;
} {
  function tenantCondition(tenantId?: string): FilterQuery<ISystemGrant> {
    return tenantId != null
      ? { $and: [{ $or: [{ tenantId }, { tenantId: { $exists: false } }] }] }
      : { tenantId: { $exists: false } };
  }

  function buildPlatformUpgradeOps(principalIds: Array<Types.ObjectId | string>, now: Date) {
    return principalIds.flatMap((principalId) =>
      PlatformAdminReconcileCapabilities.map((capability) => ({
        updateOne: {
          filter: {
            principalType: PrincipalType.USER,
            principalId,
            capability,
            tenantId: { $exists: false },
          },
          update: {
            $setOnInsert: {
              principalType: PrincipalType.USER,
              principalId,
              capability,
              grantedAt: now,
              grantedBy: principalId,
            },
          },
          upsert: true,
        },
      })),
    );
  }

  async function loadPlatformCapabilityReconcilePlan(): Promise<{
    eligible: Array<{
      principalId: Types.ObjectId;
      missing: SystemCapability[];
      alreadyHeld: SystemCapability[];
    }>;
    misstoredAnchorGrants: Array<{ principalId: string; tenantId: string | null }>;
  }> {
    const SystemGrant = mongoose.models.SystemGrant as Model<ISystemGrant>;
    const [admins, misstored] = await Promise.all([
      SystemGrant.find({
        principalType: PrincipalType.USER,
        capability: PlatformAdminAnchorCapability,
        tenantId: { $exists: false },
      })
        .select('principalId')
        .lean<Array<{ principalId: Types.ObjectId }>>(),
      SystemGrant.find({
        principalType: PrincipalType.USER,
        capability: PlatformAdminAnchorCapability,
        tenantId: { $exists: true },
      })
        .select('principalId tenantId')
        .lean<Array<{ principalId: Types.ObjectId; tenantId?: string | null }>>(),
    ]);

    const principalIds = admins.map((row) => row.principalId);
    const heldDocs =
      principalIds.length === 0
        ? []
        : await SystemGrant.find({
            principalType: PrincipalType.USER,
            principalId: { $in: principalIds },
            capability: { $in: [...PlatformAdminReconcileCapabilities] },
            tenantId: { $exists: false },
          })
            .select('principalId capability')
            .lean<Array<{ principalId: Types.ObjectId; capability: SystemCapability }>>();

    const heldByPrincipal = new Map<string, Set<SystemCapability>>();
    for (const doc of heldDocs) {
      const key = String(doc.principalId);
      const held = heldByPrincipal.get(key) ?? new Set<SystemCapability>();
      held.add(doc.capability);
      heldByPrincipal.set(key, held);
    }

    return {
      eligible: admins.map(({ principalId }) => {
        const held = heldByPrincipal.get(String(principalId)) ?? new Set<SystemCapability>();
        return {
          principalId,
          alreadyHeld: PlatformAdminReconcileCapabilities.filter((capability) =>
            held.has(capability),
          ),
          missing: PlatformAdminReconcileCapabilities.filter((capability) => !held.has(capability)),
        };
      }),
      misstoredAnchorGrants: misstored.map((row) => ({
        principalId: String(row.principalId),
        tenantId: row.tenantId ?? null,
      })),
    };
  }

  function toPlatformCapabilityReconcileResult(
    dryRun: boolean,
    plan: Awaited<ReturnType<typeof loadPlatformCapabilityReconcilePlan>>,
    appliedCount: number,
  ): PlatformCapabilityReconcileResult {
    return {
      dryRun,
      anchor: PlatformAdminAnchorCapability,
      capabilities: [...PlatformAdminReconcileCapabilities],
      eligible: plan.eligible.map((row) => ({
        principalId: String(row.principalId),
        missing: row.missing,
        alreadyHeld: row.alreadyHeld,
      })),
      appliedCount,
      misstoredAnchorGrants: plan.misstoredAnchorGrants,
    };
  }

  /**
   * Check if any of the given principals holds a specific capability.
   * Follows the same principal-resolution pattern as AclEntry:
   * getUserPrincipals → $or query.
   *
   * @param principals - Resolved principal list from getUserPrincipals
   * @param capability - The capability to check
   * @param tenantId  - If present, checks tenant-scoped grant; if absent, checks platform-level
   */
  async function hasCapabilityForPrincipals({
    principals,
    capability,
    tenantId,
  }: {
    principals: Array<{ principalType: PrincipalType; principalId?: string | Types.ObjectId }>;
    capability: SystemCapability;
    tenantId?: string;
  }): Promise<boolean> {
    const SystemGrant = mongoose.models.SystemGrant as Model<ISystemGrant>;
    const principalsQuery = principals
      .filter(
        (p): p is typeof p & { principalId: string | Types.ObjectId } =>
          p.principalType !== PrincipalType.PUBLIC && p.principalId != null,
      )
      .map((p) => ({
        principalType: p.principalType,
        principalId: normalizePrincipalId(p.principalId, p.principalType),
      }));

    if (!principalsQuery.length) {
      return false;
    }

    const impliedBy = reverseImplications[capability as keyof typeof reverseImplications] ?? [];
    const parents = getParentCapabilities(capability);
    const allMatches = [capability, ...impliedBy, ...parents];
    const capabilityQuery = allMatches.length > 1 ? { $in: allMatches } : capability;

    const query: FilterQuery<ISystemGrant> = {
      $or: principalsQuery,
      capability: capabilityQuery,
      ...tenantCondition(tenantId),
    };

    const doc = await SystemGrant.exists(query);
    return doc != null;
  }

  async function getPlatformAdminUserIds(userIds: string[]): Promise<string[]> {
    if (userIds.length === 0) return [];
    const SystemGrant = mongoose.models.SystemGrant as Model<ISystemGrant>;
    const grants = await SystemGrant.find({
      principalType: PrincipalType.USER,
      principalId: { $in: userIds.map((id) => normalizePrincipalId(id, PrincipalType.USER)) },
      capability: PlatformAdminAnchorCapability,
      tenantId: { $exists: false },
    })
      .select('principalId')
      .lean<Array<Pick<ISystemGrant, 'principalId'>>>();
    return grants.map((grant) => String(grant.principalId));
  }

  /** Only grants with no tenantId participate in a platform capability check. */
  async function hasPlatformCapabilityForPrincipals({
    principals,
    capability,
  }: {
    principals: Array<{ principalType: PrincipalType; principalId?: string | Types.ObjectId }>;
    capability: SystemCapability;
  }): Promise<boolean> {
    const platformPrincipals = isPlatformOnlyCapability(capability)
      ? principals.filter((principal) => principal.principalType === PrincipalType.USER)
      : principals;
    return hasCapabilityForPrincipals({ principals: platformPrincipals, capability });
  }

  /**
   * Returns the subset of `capabilities` that any of the given principals hold.
   * Single DB round-trip — replaces N parallel `hasCapabilityForPrincipals` calls.
   */
  async function getHeldCapabilities({
    principals,
    capabilities,
    tenantId,
  }: {
    principals: Array<{ principalType: PrincipalType; principalId?: string | Types.ObjectId }>;
    capabilities: SystemCapability[];
    tenantId?: string;
  }): Promise<Set<SystemCapability>> {
    const SystemGrant = mongoose.models.SystemGrant as Model<ISystemGrant>;
    const principalsQuery = principals
      .filter(
        (p): p is typeof p & { principalId: string | Types.ObjectId } =>
          p.principalType !== PrincipalType.PUBLIC && p.principalId != null,
      )
      .map((p) => ({
        principalType: p.principalType,
        principalId: normalizePrincipalId(p.principalId, p.principalType as PrincipalType),
      }));

    if (!principalsQuery.length || !capabilities.length) {
      return new Set();
    }

    const allCaps = new Set<string>([
      ...capabilities,
      ...capabilities.flatMap(
        (cap) => reverseImplications[cap as keyof typeof reverseImplications] ?? [],
      ),
      ...capabilities.flatMap(getParentCapabilities),
    ]);

    const docs = await SystemGrant.find(
      {
        $or: principalsQuery,
        capability: { $in: [...allCaps] },
        ...tenantCondition(tenantId),
      },
      { capability: 1, _id: 0 },
    ).lean();

    const held = new Set<string>(docs.map((d) => d.capability));
    const result = new Set<SystemCapability>();
    for (const cap of capabilities) {
      if (held.has(cap)) {
        result.add(cap);
        continue;
      }
      const implied = reverseImplications[cap as keyof typeof reverseImplications];
      if (implied?.some((imp) => held.has(imp))) {
        result.add(cap);
        continue;
      }
      if (getParentCapabilities(cap).some((p) => held.has(p))) {
        result.add(cap);
      }
    }

    return result;
  }

  /**
   * Grant a capability to a principal. Upsert — idempotent.
   */
  async function grantCapability(
    {
      principalType,
      principalId,
      capability,
      tenantId,
      grantedBy,
    }: {
      principalType: PrincipalType;
      principalId: string | Types.ObjectId;
      capability: SystemCapability;
      tenantId?: string;
      grantedBy?: string | Types.ObjectId;
    },
    session?: ClientSession,
  ): Promise<{ grant: ISystemGrant | null; created: boolean }> {
    if (isPlatformOnlyCapability(capability)) {
      if (tenantId != null || principalType !== PrincipalType.USER) {
        throw new Error(
          `${capability} is platform-only and may only be granted directly to a USER principal`,
        );
      }
    }
    const SystemGrant = mongoose.models.SystemGrant as Model<ISystemGrant>;

    const normalizedPrincipalId = normalizePrincipalId(principalId, principalType);

    if (isPlatformOnlyCapability(capability)) {
      const owner = await SystemGrant.findOne(
        {
          principalType: PrincipalType.USER,
          capability: PlatformAdminAnchorCapability,
          tenantId: { $exists: false },
        },
        'principalId',
        { session },
      ).lean<Pick<ISystemGrant, 'principalId'>>();
      if (owner && String(owner.principalId) !== String(normalizedPrincipalId)) {
        throw new Error('LoreHelm permits only one platform administrator');
      }
      if (!owner && capability !== PlatformAdminAnchorCapability) {
        throw new Error('Platform capabilities require the platform administrator anchor grant');
      }
    }

    const filter: FilterQuery<ISystemGrant> = {
      principalType,
      principalId: normalizedPrincipalId,
      capability,
      tenantId: tenantId != null ? tenantId : { $exists: false },
    };

    /**
     * Insert-only: re-asserting an existing grant is a true no-op (no field is
     * mutated), so `created === false` reliably means "nothing changed" and the
     * caller can safely skip audit emission. `grantedAt`/`grantedBy` therefore
     * record the original grant, not the last re-assert.
     */
    const update = {
      $setOnInsert: {
        principalType,
        principalId: normalizedPrincipalId,
        capability,
        grantedAt: new Date(),
        ...(grantedBy != null && { grantedBy }),
        ...(tenantId != null && { tenantId }),
      },
    };

    try {
      /** `includeResultMetadata` surfaces `lastErrorObject.upserted` so callers
       * (audit emission) can tell a brand-new grant from an idempotent re-assert
       * atomically, without a racy pre-read. Passed inline so the metadata
       * overload is selected. */
      const result = await SystemGrant.findOneAndUpdate(filter, update, {
        upsert: true,
        new: true,
        includeResultMetadata: true,
        session,
      });
      return { grant: result.value, created: result.lastErrorObject?.upserted != null };
    } catch (err) {
      if ((err as { code?: number }).code === 11000) {
        /** A concurrent insert won the race: the row exists and we did not create
         * it, so this is not an auditable change. */
        const grant = (await SystemGrant.findOne(filter).lean()) as ISystemGrant | null;
        if (!grant && capability === PlatformAdminAnchorCapability) {
          throw new Error('LoreHelm permits only one platform administrator');
        }
        return { grant, created: false };
      }
      throw err;
    }
  }

  /**
   * Revoke a capability from a principal. Returns the deletion result so
   * callers (e.g. audit emission) can distinguish a real revoke from a
   * no-op against a grant that didn't exist.
   */
  async function revokeCapability(
    {
      principalType,
      principalId,
      capability,
      tenantId,
    }: {
      principalType: PrincipalType;
      principalId: string | Types.ObjectId;
      capability: SystemCapability;
      tenantId?: string;
    },
    session?: ClientSession,
  ): Promise<{ deletedCount: number }> {
    const SystemGrant = mongoose.models.SystemGrant as Model<ISystemGrant>;

    const normalizedPrincipalId = normalizePrincipalId(principalId, principalType);

    const filter: FilterQuery<ISystemGrant> = {
      principalType,
      principalId: normalizedPrincipalId,
      capability,
      tenantId: tenantId != null ? tenantId : { $exists: false },
    };

    const options = session ? { session } : {};
    const result = await SystemGrant.deleteOne(filter, options);
    return { deletedCount: result.deletedCount ?? 0 };
  }

  /**
   * List all capabilities held by a principal — used by the capabilities
   * introspection endpoint.
   */
  async function getCapabilitiesForPrincipal({
    principalType,
    principalId,
    tenantId,
  }: {
    principalType: PrincipalType;
    principalId: string | Types.ObjectId;
    tenantId?: string;
  }): Promise<ISystemGrant[]> {
    const SystemGrant = mongoose.models.SystemGrant as Model<ISystemGrant>;

    const filter: FilterQuery<ISystemGrant> = {
      principalType,
      principalId: normalizePrincipalId(principalId, principalType),
      ...tenantCondition(tenantId),
    };

    return await SystemGrant.find(filter).lean<ISystemGrant[]>();
  }

  const GRANTS_DEFAULT_LIMIT = 50;
  const GRANTS_MAX_LIMIT = 200;

  async function listGrants(options?: {
    tenantId?: string;
    principalTypes?: PrincipalType[];
    limit?: number;
    offset?: number;
  }): Promise<ISystemGrant[]> {
    const SystemGrant = mongoose.models.SystemGrant as Model<ISystemGrant>;
    const limit = Math.min(GRANTS_MAX_LIMIT, Math.max(1, options?.limit ?? GRANTS_DEFAULT_LIMIT));
    const offset = options?.offset ?? 0;
    const filter: FilterQuery<ISystemGrant> = {
      ...(options?.principalTypes?.length && { principalType: { $in: options.principalTypes } }),
      ...tenantCondition(options?.tenantId),
    };

    return SystemGrant.find(filter)
      .sort({ principalType: 1, capability: 1 })
      .skip(offset)
      .limit(limit)
      .lean<ISystemGrant[]>();
  }

  async function countGrants(options?: {
    tenantId?: string;
    principalTypes?: PrincipalType[];
  }): Promise<number> {
    const SystemGrant = mongoose.models.SystemGrant as Model<ISystemGrant>;
    const filter: FilterQuery<ISystemGrant> = {
      ...(options?.principalTypes?.length && { principalType: { $in: options.principalTypes } }),
      ...tenantCondition(options?.tenantId),
    };

    return SystemGrant.countDocuments(filter);
  }

  async function getCapabilitiesForPrincipals({
    principals,
    tenantId,
  }: {
    principals: Array<{ principalType: PrincipalType; principalId: string | Types.ObjectId }>;
    tenantId?: string;
  }): Promise<ISystemGrant[]> {
    if (!principals.length) {
      return [];
    }

    const SystemGrant = mongoose.models.SystemGrant as Model<ISystemGrant>;
    const principalsQuery = principals
      .filter((p) => p.principalType !== PrincipalType.PUBLIC)
      .map((p) => ({
        principalType: p.principalType,
        principalId: normalizePrincipalId(p.principalId, p.principalType),
      }));

    if (!principalsQuery.length) {
      return [];
    }

    const filter: FilterQuery<ISystemGrant> = {
      $or: principalsQuery,
      ...tenantCondition(tenantId),
    };

    return await SystemGrant.find(filter).lean<ISystemGrant[]>();
  }

  /**
   * Seed the ADMIN role with all system capabilities.
   * Context-agnostic: caller provides tenant context (e.g., `runAsSystem()` for
   * startup, `tenantStorage.run()` for future per-tenant provisioning).
   * Idempotent and concurrency-safe: uses bulkWrite with ordered:false so parallel
   * server instances (K8s rolling deploy, PM2 cluster) do not race on E11000.
   * Retries up to 3 times with exponential backoff on transient failures.
   */
  async function seedSystemGrants(): Promise<void> {
    const maxRetries = 3;
    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      try {
        const SystemGrant = mongoose.models.SystemGrant as Model<ISystemGrant>;
        const now = new Date();
        const platformAdmins = await SystemGrant.find({
          principalType: PrincipalType.USER,
          capability: PlatformAdminAnchorCapability,
          tenantId: { $exists: false },
        })
          .select('principalId')
          .lean<Array<{ principalId: Types.ObjectId }>>();
        const tenantAdminOps = Object.values(SystemCapabilities)
          .filter((capability) => !isPlatformOnlyCapability(capability))
          .map((capability) => ({
            updateOne: {
              filter: {
                principalType: PrincipalType.ROLE,
                principalId: SystemRoles.ADMIN,
                capability,
                tenantId: { $exists: false },
              },
              update: {
                $setOnInsert: {
                  principalType: PrincipalType.ROLE,
                  principalId: SystemRoles.ADMIN,
                  capability,
                  grantedAt: now,
                },
              },
              upsert: true,
            },
          }));
        const platformUpgradeOps = buildPlatformUpgradeOps(
          platformAdmins.map((row) => row.principalId),
          now,
        );
        const ops = [...tenantAdminOps, ...platformUpgradeOps];
        await tenantSafeBulkWrite(SystemGrant, ops, { ordered: false });
        logger.info(
          `[seedSystemGrants] Platform Admin principals=${platformAdmins.length} upgradeOps=${platformUpgradeOps.length}`,
        );
        return;
      } catch (err) {
        if (attempt < maxRetries) {
          const delay = 1000 * Math.pow(2, attempt - 1);
          logger.warn(
            `[seedSystemGrants] Attempt ${attempt}/${maxRetries} failed, retrying in ${delay}ms: ${(err as Error).message ?? String(err)}`,
          );
          await new Promise((resolve) => setTimeout(resolve, delay));
        } else {
          logger.error(
            '[seedSystemGrants] Failed to seed capabilities after all retries. ' +
              'Admin panel access requires these grants. Manual recovery: ' +
              'db.systemgrants.insertMany([...]) with ADMIN role grants for each capability.',
            err,
          );
        }
      }
    }
  }

  /**
   * Delete system grants for a principal.
   * Used for cascade cleanup when a principal (group, role) is deleted.
   *
   * When `tenantId` is provided, only grants scoped to **exactly** that
   * tenant are removed — platform-level grants (no tenantId) are left
   * intact so they continue to serve other tenants.
   * When `tenantId` is omitted, ALL grants for the principal are removed
   * regardless of tenant scope.
   */
  async function deleteGrantsForPrincipal(
    principalType: PrincipalType,
    principalId: string | Types.ObjectId,
    options?: { tenantId?: string; session?: ClientSession },
  ): Promise<ISystemGrant[]> {
    const SystemGrant = mongoose.models.SystemGrant as Model<ISystemGrant>;
    const normalizedPrincipalId = normalizePrincipalId(principalId, principalType);

    const filter: FilterQuery<ISystemGrant> = {
      principalType,
      principalId: normalizedPrincipalId,
      ...(options?.tenantId != null && { tenantId: options.tenantId }),
    };
    const queryOptions = options?.session ? { session: options.session } : {};
    /** Read the matching grants before deleting so cascade callers (e.g. role
     * deletion) can emit a `grant.removed` audit entry for each one. */
    const removed = await SystemGrant.find(filter, null, queryOptions).lean<ISystemGrant[]>();
    await SystemGrant.deleteMany(filter, queryOptions);
    return removed;
  }

  async function reconcilePlatformCapabilities(
    options: { dryRun?: boolean } = {},
  ): Promise<PlatformCapabilityReconcileResult> {
    const dryRun = options.dryRun === true;
    const plan = await loadPlatformCapabilityReconcilePlan();
    if (dryRun) {
      return toPlatformCapabilityReconcileResult(true, plan, 0);
    }

    const missingPrincipalIds = plan.eligible
      .filter((row) => row.missing.length > 0)
      .map((row) => row.principalId);
    if (missingPrincipalIds.length === 0) {
      return toPlatformCapabilityReconcileResult(false, plan, 0);
    }

    const SystemGrant = mongoose.models.SystemGrant as Model<ISystemGrant>;
    const result = await tenantSafeBulkWrite(
      SystemGrant,
      buildPlatformUpgradeOps(missingPrincipalIds, new Date()),
      { ordered: false },
    );
    const nextPlan = await loadPlatformCapabilityReconcilePlan();
    return toPlatformCapabilityReconcileResult(false, nextPlan, result.upsertedCount);
  }

  return {
    grantCapability,
    seedSystemGrants,
    reconcilePlatformCapabilities,
    revokeCapability,
    hasCapabilityForPrincipals,
    hasPlatformCapabilityForPrincipals,
    getHeldCapabilities,
    getPlatformAdminUserIds,
    listGrants,
    countGrants,
    getCapabilitiesForPrincipal,
    getCapabilitiesForPrincipals,
    deleteGrantsForPrincipal,
  };
}

export type SystemGrantMethods = ReturnType<typeof createSystemGrantMethods>;
