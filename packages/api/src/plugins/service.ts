import { publicMarketsEnabled } from './policy';
import { SkillExecutorClient } from '~/sandbox/client';
import { pluginExecutionReadiness } from '~/sandbox/readiness';
import { cancelSkillTasks } from '~/sandbox/execution';
import type { SkillExecutionDependencies } from '~/sandbox/execution';
import type { SandboxHealth } from '~/sandbox/contract';
import { Types } from 'mongoose';
import type { PipelineStage } from 'mongoose';
import { createPluginInstallationModel, createPluginPackageModel } from '@lorehelm/data-schemas';
import type {
  PluginBackendStatus,
  PluginInstallationView,
  PluginInstallationSummary,
  PluginInventory,
  PluginRequirements,
} from '@lorehelm/data-provider';
import type { PluginPackageRecord, PluginInstallationRecord } from '@lorehelm/data-schemas';
import { pluginPath, verifyPluginPackage, readPluginZip, sha256 } from './archive';
import { SkillHubMarket } from './market';
import { PluginStorage } from './storage';
import { withPluginIO } from './limits';
import { PluginError } from './errors';

export interface PluginOwner {
  tenantId: string;
  userId: string;
}
export interface PluginRequest {
  tenantId?: string;
  user?: { id?: string; tenantId?: string } | null;
}
export function pluginOwner(req: PluginRequest): PluginOwner {
  const tenantId = req.tenantId ?? req.user?.tenantId;
  const userId = req.user?.id;
  if (!tenantId || !userId) throw new PluginError('PLUGIN_IDENTITY_REQUIRED', 403);
  return { tenantId, userId };
}
export function pluginBackendStatus(codeExecutionAllowed = false): PluginBackendStatus {
  const explicitBackend = Boolean(process.env.SKILL_EXECUTOR_URL?.trim());
  return {
    codeExecutionAllowed,
    explicitBackend,
    executionBackendReady: explicitBackend ? 'UNVERIFIED' : 'NOT_CONFIGURED',
    reason: explicitBackend ? 'EXECUTION_BACKEND_UNVERIFIED' : 'EXECUTION_BACKEND_NOT_CONFIGURED',
  };
}
export const instructionReady = (pack: Pick<PluginPackageRecord, 'requirements'>): boolean =>
  pack.requirements.mode === 'INSTRUCTIONS' && pack.requirements.compatible;
export type PluginSnapshot = {
  installationId: string;
  packageId: string;
  version: string;
  digest: string;
  name: string;
  description: string;
  runtimeStatus: 'INSTRUCTIONS_READY' | 'EXECUTION_READY' | 'BLOCKED';
};

export class PersonalPluginService {
  executionDependencies?: (req: PluginRequest, scope: object) => SkillExecutionDependencies;
  private healthCheck?: { until: number; pending: Promise<SandboxHealth | undefined> };
  private assessments = new Map<string, { ready: boolean; reasons: string[] }>();
  async backendHealth(): Promise<SandboxHealth | undefined> {
    if (!this.healthCheck || this.healthCheck.until <= Date.now())
      this.healthCheck = { until: Date.now() + 5000, pending: new SkillExecutorClient().health() };
    return this.healthCheck.pending;
  }

  async executionStatus(codeExecutionAllowed = false): Promise<PluginBackendStatus> {
    const base = pluginBackendStatus(codeExecutionAllowed);
    if (!base.explicitBackend) return base;
    try {
      const health = await this.backendHealth();
      return {
        ...base,
        executionBackendReady: health?.ready ? 'READY' : 'UNAVAILABLE',
        reason: health?.reason ?? 'EXECUTION_BACKEND_UNVERIFIED',
        profile: health?.profile,
        imageId: health?.imageId,
      };
    } catch {
      return { ...base, executionBackendReady: 'UNAVAILABLE', reason: 'SANDBOX_UNAVAILABLE' };
    }
  }

  async verifiedFiles(pack: PluginPackageRecord): Promise<Map<string, Buffer>> {
    return (
      await verifyPluginPackage(
        await this.storage.read(pack.digest),
        { version: pack.version, files: pack.files, count: pack.files.length },
        undefined,
        pack.externalId,
      )
    ).files;
  }

  async executionPackage(
    owner: PluginOwner,
    snapshot: PluginSnapshot,
  ): Promise<{ files: Map<string, Buffer>; requirements: PluginRequirements }> {
    if (!publicMarketsEnabled()) throw new PluginError('PLUGIN_DEPENDENCY_REPAIR_REQUIRED', 410);
    const row = await this.installation(owner, snapshot.installationId);
    if (!row.enabled) throw new PluginError('PLUGIN_DISABLED', 403);
    const pack = await this.package(snapshot.packageId);
    if (
      row.externalId !== pack.externalId ||
      pack.version !== snapshot.version ||
      pack.digest !== snapshot.digest
    )
      throw new PluginError('PLUGIN_SNAPSHOT_MISMATCH', 409);
    return { requirements: pack.requirements, files: await this.verifiedFiles(pack) };
  }

  private async assess(pack: PluginPackageRecord) {
    const health = await this.backendHealth().catch(() => undefined);
    if (!health?.ready)
      return { ready: false, reasons: [health?.reason ?? pluginBackendStatus().reason] };
    const key = pack.digest + ':' + health.imageId;
    const saved = this.assessments.get(key);
    if (saved) return saved;
    const result = pluginExecutionReadiness(
      await this.verifiedFiles(pack),
      pack.requirements,
      health,
    );
    if (this.assessments.size >= 64) this.assessments.delete(this.assessments.keys().next().value!);
    this.assessments.set(key, result);
    return result;
  }

  readonly packages: import('mongoose').Model<PluginPackageRecord>;
  readonly installations: import('mongoose').Model<PluginInstallationRecord>;
  constructor(
    mongoose: typeof import('mongoose'),
    readonly market: SkillHubMarket = new SkillHubMarket(),
    readonly storage: PluginStorage = new PluginStorage(),
  ) {
    this.packages = createPluginPackageModel(mongoose);
    this.installations = createPluginInstallationModel(mongoose);
  }

  private id(value: string): string {
    if (!Types.ObjectId.isValid(value)) throw new PluginError('PLUGIN_NOT_FOUND', 404);
    return value;
  }

  async installation(
    owner: PluginOwner,
    id: string,
  ): Promise<PluginInstallationRecord & { _id: Types.ObjectId }> {
    const row = await this.installations.findOne({ ...owner, _id: this.id(id) }).lean();
    if (!row) throw new PluginError('PLUGIN_NOT_FOUND', 404);
    return row;
  }

  async package(id: string): Promise<PluginPackageRecord & { _id: Types.ObjectId }> {
    const pack = await this.packages.findById(this.id(id)).lean();
    if (!pack) throw new PluginError('PACKAGE_MISSING', 409);
    return pack;
  }

  async view(
    owner: PluginOwner,
    id: string,
    codeExecutionAllowed = false,
  ): Promise<PluginInstallationView> {
    const row = await this.installation(owner, id);
    const pack = await this.package(row.packageId);
    const execution = instructionReady(pack) ? undefined : await this.assess(pack);
    let runtimeStatus: PluginInstallationView['runtimeStatus'] = 'BLOCKED';
    if (execution?.ready) runtimeStatus = 'EXECUTION_READY';
    if (instructionReady(pack)) runtimeStatus = 'INSTRUCTIONS_READY';
    return {
      id: String(row._id),
      revision: row.revision,
      source: row.source,
      externalId: row.externalId,
      name: pack.name,
      description: pack.description,
      publisher: pack.publisher,
      distributionSource: pack.distributionSource,
      version: pack.version,
      digest: pack.digest,
      enabled: row.enabled,
      installationStatus: row.installationStatus,
      runtimeStatus,
      pluginDependenciesReady: instructionReady(pack) || execution?.ready ? 'READY' : 'UNVERIFIED',
      requirements: execution
        ? { ...pack.requirements, reasons: execution.reasons }
        : pack.requirements,
      files: pack.files,
      verification: pack.verification,
      signatureStatus: pack.signatureStatus,
      backend: await this.executionStatus(codeExecutionAllowed),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  async list(owner: PluginOwner, codeExecutionAllowed = false, page = 1): Promise<PluginInventory> {
    const rows = await this.installations
      .find(owner)
      .sort({ createdAt: -1, _id: -1 })
      .skip((page - 1) * 20)
      .limit(20)
      .select('_id')
      .lean();
    return {
      total: await this.installations.countDocuments(owner),
      installations: await Promise.all(
        rows.map((r) => this.view(owner, String(r._id), codeExecutionAllowed)),
      ),
      backend: await this.executionStatus(codeExecutionAllowed),
    };
  }

  async acquire(
    slug: string,
    version: string,
    signal?: AbortSignal,
  ): Promise<PluginPackageRecord & { _id: Types.ObjectId }> {
    if (!publicMarketsEnabled()) throw new PluginError('PLUGIN_MARKET_RETIRED', 410);
    return withPluginIO(() => this.acquirePackage(slug, version, signal));
  }

  private async acquirePackage(
    slug: string,
    version: string,
    signal?: AbortSignal,
  ): Promise<PluginPackageRecord & { _id: Types.ObjectId }> {
    await this.packages.init();
    const detail = await this.market.detail(slug, signal);
    if (!detail.versions.some((v) => v.version === version))
      throw new PluginError('VERSION_NOT_LISTED', 409);
    const [manifest, bytes] = await Promise.all([
      this.market.manifest(slug, version, signal),
      this.market.download(slug, version, signal),
    ]);
    const verified = await verifyPluginPackage(bytes, manifest, signal, slug);
    const existing = await this.packages
      .findOne({ source: 'skillhub', externalId: slug, version })
      .lean();
    if (existing && existing.digest !== verified.digest)
      throw new PluginError('VERSION_CONTENT_CHANGED', 409);
    signal?.throwIfAborted();
    await this.storage.save(verified.digest, bytes);
    try {
      return await this.packages
        .findOneAndUpdate(
          { source: 'skillhub', externalId: slug, version },
          {
            $setOnInsert: {
              source: 'skillhub',
              externalId: slug,
              version,
              digest: verified.digest,
              storageKey: verified.digest,
              name: detail.item.name,
              description: detail.item.descriptionZh || detail.item.description,
              publisher: detail.item.publisher,
              distributionSource: detail.item.distributionSource,
              files: manifest.files,
              requirements: verified.requirements,
              verification: 'FILES_VERIFIED',
              signatureStatus: 'NOT_VERIFIED',
            },
          },
          { upsert: true, new: true, setDefaultsOnInsert: true },
        )
        .lean()
        .then((pack) => {
          if (!pack || pack.digest !== verified.digest)
            throw new PluginError('VERSION_CONTENT_CHANGED', 409);
          return pack;
        });
    } catch (error) {
      if ((error as { code?: number }).code !== 11000) throw error;
      const pack = await this.packages
        .findOne({ source: 'skillhub', externalId: slug, version })
        .lean();
      if (!pack || pack.digest !== verified.digest)
        throw new PluginError('VERSION_CONTENT_CHANGED', 409);
      return pack;
    }
  }

  async install(
    owner: PluginOwner,
    slug: string,
    version: string,
    signal?: AbortSignal,
  ): Promise<PluginInstallationView> {
    if (!publicMarketsEnabled()) throw new PluginError('PLUGIN_MARKET_RETIRED', 410);
    await this.installations.init();
    const pack = await this.acquire(slug, version, signal);
    signal?.throwIfAborted();
    const filter = { ...owner, source: 'skillhub' as const, externalId: slug };
    let row;
    try {
      row = await this.installations
        .findOneAndUpdate(
          filter,
          {
            $setOnInsert: {
              ...filter,
              packageId: String(pack._id),
              version,
              enabled: false,
              revision: 1,
              installationStatus: 'INSTALLED',
              runtimeStatus: instructionReady(pack) ? 'INSTRUCTIONS_READY' : 'BLOCKED',
            },
          },
          { upsert: true, new: true },
        )
        .lean();
    } catch (error) {
      if ((error as { code?: number }).code !== 11000) throw error;
      row = await this.installations.findOne(filter).lean();
    }
    if (!row) throw new PluginError('INSTALLATION_CONFLICT', 409);
    if (row.version !== version) throw new PluginError('ALREADY_INSTALLED_USE_UPDATE', 409);
    return this.view(owner, String(row._id));
  }

  async update(
    owner: PluginOwner,
    id: string,
    revision: number,
    version: string,
    signal?: AbortSignal,
  ): Promise<PluginInstallationView> {
    if (!publicMarketsEnabled()) throw new PluginError('PLUGIN_MARKET_RETIRED', 410);
    const old = await this.installation(owner, id);
    if (old.revision !== revision) throw new PluginError('INSTALLATION_CONFLICT', 409);
    const pack = await this.acquire(old.externalId, version, signal);
    signal?.throwIfAborted();
    const changed = await this.installations
      .findOneAndUpdate(
        { ...owner, _id: id, revision },
        {
          $set: {
            packageId: String(pack._id),
            version,
            runtimeStatus: instructionReady(pack) ? 'INSTRUCTIONS_READY' : 'BLOCKED',
          },
          $inc: { revision: 1 },
        },
        { new: true },
      )
      .lean();
    if (!changed) throw new PluginError('INSTALLATION_CONFLICT', 409);
    return this.view(owner, id);
  }

  async enable(
    owner: PluginOwner,
    id: string,
    revision: number,
    enabled: boolean,
  ): Promise<PluginInstallationView> {
    if (!publicMarketsEnabled()) throw new PluginError('PLUGIN_MARKET_RETIRED', 410);
    const row = await this.installations
      .findOneAndUpdate(
        { ...owner, _id: this.id(id), revision },
        { $set: { enabled }, $inc: { revision: 1 } },
        { new: true },
      )
      .lean();
    if (!row) {
      await this.installation(owner, id);
      throw new PluginError('INSTALLATION_CONFLICT', 409);
    }
    if (!enabled) await cancelSkillTasks(owner, id);
    return this.view(owner, id);
  }

  async uninstall(owner: PluginOwner, id: string, revision: number): Promise<void> {
    if (!publicMarketsEnabled()) throw new PluginError('PLUGIN_MARKET_RETIRED', 410);
    const result = await this.installations.deleteOne({ ...owner, _id: this.id(id), revision });
    if (result.deletedCount) await cancelSkillTasks(owner, id);
    if (!result.deletedCount) {
      await this.installation(owner, id);
      throw new PluginError('INSTALLATION_CONFLICT', 409);
    }
  }

  async lookup(
    owner: PluginOwner,
    externalId: string,
    codeExecutionAllowed = false,
  ): Promise<PluginInstallationView | null> {
    const row = await this.installations
      .findOne({ ...owner, source: 'skillhub', externalId })
      .select('_id')
      .lean();
    return row ? this.view(owner, String(row._id), codeExecutionAllowed) : null;
  }

  async summaries(owner: PluginOwner, externalIds: string[]): Promise<PluginInstallationSummary[]> {
    return this.installations
      .find({ ...owner, source: 'skillhub', externalId: { $in: externalIds } })
      .select('externalId version enabled runtimeStatus -_id')
      .lean<PluginInstallationSummary[]>();
  }

  async candidates(owner: PluginOwner): Promise<PluginSnapshot[]> {
    if (!publicMarketsEnabled()) return [];
    return (await this.catalog(owner, '', 1, 20)).items;
  }

  async catalog(
    owner: PluginOwner,
    query: string,
    page: number,
    limit: number,
  ): Promise<{ items: PluginSnapshot[]; hasMore: boolean }> {
    if (!publicMarketsEnabled()) return {items:[],hasMore:false};
    const words = query.toLocaleLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
    const stages: PipelineStage[] = [
      { $match: { ...owner, enabled: true } },
      {
        $lookup: {
          from: this.packages.collection.name,
          let: { packageId: { $toObjectId: '$packageId' } },
          pipeline: [{ $match: { $expr: { $eq: ['$_id', '$$packageId'] } } }],
          as: 'pack',
        },
      },
      { $unwind: '$pack' },
    ];
    for (const word of words) {
      const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      stages.push({
        $match: {
          $or: [
            { 'pack.name': { $regex: escaped, $options: 'i' } },
            { 'pack.description': { $regex: escaped, $options: 'i' } },
          ],
        },
      });
    }
    stages.push(
      { $sort: { createdAt: -1, _id: -1 } },
      { $skip: (page - 1) * limit },
      { $limit: limit + 1 },
      {
        $project: {
          _id: 0,
          installationId: { $toString: '$_id' },
          packageId: 1,
          version: '$pack.version',
          digest: '$pack.digest',
          name: '$pack.name',
          description: { $substrCP: ['$pack.description', 0, 300] },
          runtimeStatus: {
            $cond: [
              {
                $and: [
                  { $eq: ['$pack.requirements.mode', 'INSTRUCTIONS'] },
                  '$pack.requirements.compatible',
                ],
              },
              'INSTRUCTIONS_READY',
              'BLOCKED',
            ],
          },
        },
      },
    );
    const rows = await this.installations
      .aggregate<PluginSnapshot>(stages)
      .option({ maxTimeMS: 2000 })
      .exec();
    const visible = rows.slice(0, limit);
    if ((await this.backendHealth().catch(() => undefined))?.ready) {
      await Promise.all(
        visible.map(async (row) => {
          if (row.runtimeStatus === 'BLOCKED')
            row.runtimeStatus = (await this.view(owner, row.installationId)).runtimeStatus;
        }),
      );
    }
    return { items: visible, hasMore: rows.length > limit };
  }

  async document(
    owner: PluginOwner,
    id: string,
    version?: string,
  ): Promise<{ version: string; body: string }> {
    return withPluginIO(async () => {
      const row = await this.installation(owner, id);
      if (version && row.version !== version) throw new PluginError('INSTALLATION_CONFLICT', 409);
      const pack = await this.package(row.packageId);
      const file = pack.files.find((f) => f.path === 'SKILL.md');
      if (!file || file.size > 256 * 1024) throw new PluginError('SKILL_FILE_MISSING_OR_TOO_LARGE');
      const files = await readPluginZip(
        await this.storage.read(pack.digest),
        undefined,
        'SKILL.md',
      );
      const bytes = files.get('SKILL.md');
      if (!bytes || sha256(bytes) !== file.sha256) throw new PluginError('FILE_DIGEST_MISMATCH');
      return { version: pack.version, body: bytes.toString('utf8') };
    });
  }

  async read(owner: PluginOwner, snapshot: PluginSnapshot, relativePath: string): Promise<string> {
    return withPluginIO(() => this.readResource(owner, snapshot, relativePath));
  }

  private async readResource(
    owner: PluginOwner,
    snapshot: PluginSnapshot,
    relativePath: string,
  ): Promise<string> {
    const row = await this.installation(owner, snapshot.installationId);
    if (!row.enabled) throw new PluginError('PLUGIN_DISABLED', 403);
    pluginPath(relativePath);
    const pack = await this.package(snapshot.packageId);
    if (
      pack.externalId !== row.externalId ||
      pack.version !== snapshot.version ||
      pack.digest !== snapshot.digest
    )
      throw new PluginError('PLUGIN_SNAPSHOT_MISMATCH', 409);
    if (!/\.(?:md|txt|json|ya?ml|csv|py)$/i.test(relativePath))
      throw new PluginError('PLUGIN_RESOURCE_NOT_READABLE', 403);
    const file = pack.files.find((f) => f.path === relativePath);
    if (!file || file.size > 64 * 1024)
      throw new PluginError('PLUGIN_RESOURCE_MISSING_OR_TOO_LARGE', 404);
    const files = await readPluginZip(
      await this.storage.read(pack.digest),
      undefined,
      relativePath,
    );
    const bytes = files.get(relativePath);
    if (!bytes || bytes.length !== file.size || sha256(bytes) !== file.sha256)
      throw new PluginError('FILE_DIGEST_MISMATCH');
    const current = await this.installation(owner, snapshot.installationId);
    if (!current.enabled) throw new PluginError('PLUGIN_DISABLED', 403);
    return bytes.toString('utf8');
  }
}
