import type { Model, Types } from 'mongoose';
import { runAsSystem } from '~/config/tenantContext';
import type {
  EmbeddingProfileDTO,
  EmbeddingProfileProvider,
  EmbeddingProfileScope,
  IEmbeddingProfileDocument,
} from '~/types/embeddingProfile';
import { computeEmbeddingFingerprint, normalizeEmbeddingProfileBaseUrl } from '~/embeddingProfiles';
import { encryptV2 } from '~/crypto';

export type EmbeddingProfileOwnerScope = {
  tenantId: string;
  ownerUserId: string | Types.ObjectId;
  /** Omitted for backwards-compatible PERSONAL authority. */
  scope?: EmbeddingProfileScope;
};

export type CreateEmbeddingProfileInput = {
  /** @deprecated Display name is derived from model. */
  name?: string;
  provider: EmbeddingProfileProvider;
  baseUrl: string;
  model: string;
  dimensions?: number | null;
  credential?: string;
};

export type UpdateEmbeddingProfileInput = Partial<
  Pick<CreateEmbeddingProfileInput, 'name' | 'provider' | 'baseUrl' | 'model' | 'dimensions'>
> & {
  credential?: string;
  clearCredential?: boolean;
};

export type EmbeddingProfileTestConfig = {
  id: string;
  provider: EmbeddingProfileProvider;
  baseUrl: string;
  model: string;
  dimensions: number | null;
  credentialEncrypted?: string;
  configVersion: number;
  embeddingFingerprint: string;
  status: EmbeddingProfileDTO['status'];
};

export type CompleteEmbeddingProfileTestInput = {
  expectedConfigVersion: number;
  status: 'READY' | 'ERROR';
  testedAt: Date;
  detectedDimensions?: number;
  embeddingFingerprint?: string;
  runtimeHealth?: EmbeddingProfileDTO['runtimeHealth'];
  runtimeErrorCode?: string | null;
  preserveProfileStatus?: boolean;
};

function normalizeScope(scope: EmbeddingProfileOwnerScope): {
  tenantId: string;
  ownerUserId: string;
  scope: EmbeddingProfileScope;
} {
  const tenantId = scope.tenantId.trim();
  const ownerUserId = scope.ownerUserId.toString().trim();
  if (!tenantId || !ownerUserId) {
    throw new Error('EmbeddingProfile tenant and owner scope is required');
  }
  return { tenantId, ownerUserId, scope: scope.scope ?? 'PERSONAL' };
}

function scopeFilter(scope: EmbeddingProfileOwnerScope): {
  tenantId: string;
  scope: EmbeddingProfileScope;
  ownerUserId?: string;
} {
  const normalized = normalizeScope(scope);
  return normalized.scope === 'PERSONAL'
    ? normalized
    : { tenantId: normalized.tenantId, scope: normalized.scope };
}

function toDTO(profile: IEmbeddingProfileDocument): EmbeddingProfileDTO {
  return {
    id: profile._id.toString(),
    name: profile.name,
    scope: profile.scope,
    provider: profile.provider,
    baseUrl: profile.baseUrl,
    model: profile.model,
    dimensions: profile.dimensions ?? null,
    configVersion: profile.configVersion,
    embeddingFingerprint: profile.embeddingFingerprint,
    status: profile.status,
    hasCredential: Boolean(profile.credentialEncrypted),
    lastTestedAt: profile.lastTestedAt ?? null,
    runtimeHealth: profile.runtimeHealth ?? 'UNKNOWN',
    lastRuntimeErrorCode: profile.lastRuntimeErrorCode ?? null,
    lastRuntimeFailedAt: profile.lastRuntimeFailedAt ?? null,
    lastRuntimeSucceededAt: profile.lastRuntimeSucceededAt ?? null,
    createdAt: profile.createdAt,
    updatedAt: profile.updatedAt,
  };
}

function hasOwn<T extends object>(value: T, key: PropertyKey): boolean {
  return Object.prototype.hasOwnProperty.call(value, key);
}

export function createEmbeddingProfileMethods(
  mongoose: typeof import('mongoose'),
): EmbeddingProfileMethods {
  const profiles = () => mongoose.models.EmbeddingProfile as Model<IEmbeddingProfileDocument>;

  function idFilter(id: string): { _id: Types.ObjectId } | null {
    if (!mongoose.isObjectIdOrHexString(id)) {
      return null;
    }
    return { _id: new mongoose.Types.ObjectId(id) };
  }

  async function createEmbeddingProfile(
    scope: EmbeddingProfileOwnerScope,
    input: CreateEmbeddingProfileInput,
  ): Promise<EmbeddingProfileDTO> {
    const ownerScope = normalizeScope(scope);
    const baseUrl = normalizeEmbeddingProfileBaseUrl(input.baseUrl);
    const model = input.model.trim();
    const credentialEncrypted =
      input.credential !== undefined ? await encryptV2(input.credential) : undefined;

    const profile = await profiles().create({
      ...ownerScope,
      name: model,
      scope: ownerScope.scope,
      provider: input.provider,
      baseUrl,
      model,
      dimensions: input.dimensions ?? null,
      credentialEncrypted,
      configVersion: 1,
      embeddingFingerprint: computeEmbeddingFingerprint({
        provider: input.provider,
        baseUrl,
        model,
        dimensions: input.dimensions ?? null,
      }),
      status: 'UNVERIFIED',
      lastTestedAt: null,
      runtimeHealth: 'UNKNOWN',
      lastRuntimeErrorCode: null,
      lastRuntimeFailedAt: null,
      lastRuntimeSucceededAt: null,
    });

    return toDTO(profile);
  }

  async function listEmbeddingProfiles(
    scope: EmbeddingProfileOwnerScope,
  ): Promise<EmbeddingProfileDTO[]> {
    const ownerScope = scopeFilter(scope);
    const results = await profiles()
      .find(ownerScope)
      .select('+credentialEncrypted')
      .sort({ updatedAt: -1 });
    return results.map(toDTO);
  }

  async function getEmbeddingProfile(
    scope: EmbeddingProfileOwnerScope,
    id: string,
  ): Promise<EmbeddingProfileDTO | null> {
    const objectId = idFilter(id);
    if (!objectId) {
      return null;
    }
    const profile = await profiles()
      .findOne({ ...scopeFilter(scope), ...objectId })
      .select('+credentialEncrypted');
    return profile ? toDTO(profile) : null;
  }

  async function getEmbeddingProfileForTest(
    scope: EmbeddingProfileOwnerScope,
    id: string,
  ): Promise<EmbeddingProfileTestConfig | null> {
    const objectId = idFilter(id);
    if (!objectId) {
      return null;
    }
    const profile = await profiles()
      .findOne({ ...scopeFilter(scope), ...objectId })
      .select('+credentialEncrypted');
    if (!profile) {
      return null;
    }
    return {
      id: profile._id.toString(),
      provider: profile.provider,
      baseUrl: profile.baseUrl,
      model: profile.model,
      dimensions: profile.dimensions ?? null,
      credentialEncrypted: profile.credentialEncrypted,
      configVersion: profile.configVersion,
      embeddingFingerprint: profile.embeddingFingerprint,
      status: profile.status,
    };
  }

  async function completeEmbeddingProfileTest(
    scope: EmbeddingProfileOwnerScope,
    id: string,
    input: CompleteEmbeddingProfileTestInput,
  ): Promise<EmbeddingProfileDTO | null> {
    const objectId = idFilter(id);
    if (!objectId) {
      return null;
    }
    const detectsDimensions = input.detectedDimensions !== undefined;
    if (detectsDimensions && (!input.embeddingFingerprint || input.status !== 'READY')) {
      throw new Error('Detected dimensions require a READY result and embedding fingerprint');
    }

    const profile = await profiles()
      .findOneAndUpdate(
        {
          ...scopeFilter(scope),
          ...objectId,
          configVersion: input.expectedConfigVersion,
        },
        {
          $set: {
            ...(!input.preserveProfileStatus && { status: input.status }),
            lastTestedAt: input.testedAt,
            ...(input.runtimeHealth && { runtimeHealth: input.runtimeHealth }),
            ...(input.runtimeErrorCode !== undefined && {
              lastRuntimeErrorCode: input.runtimeErrorCode,
            }),
            ...(input.runtimeHealth === 'HEALTHY' && {
              lastRuntimeSucceededAt: input.testedAt,
              lastRuntimeFailedAt: null,
            }),
            ...((input.runtimeHealth === 'ERROR' || input.runtimeHealth === 'DEGRADED') && {
              lastRuntimeFailedAt: input.testedAt,
            }),
            ...(detectsDimensions && {
              dimensions: input.detectedDimensions,
              embeddingFingerprint: input.embeddingFingerprint,
            }),
          },
          ...(detectsDimensions && { $inc: { configVersion: 1 } }),
        },
        { new: true, runValidators: true },
      )
      .select('+credentialEncrypted');
    return profile ? toDTO(profile) : null;
  }

  async function updateEmbeddingProfile(
    scope: EmbeddingProfileOwnerScope,
    id: string,
    input: UpdateEmbeddingProfileInput,
  ): Promise<EmbeddingProfileDTO | null> {
    if (input.credential !== undefined && input.clearCredential !== undefined) {
      throw new Error('credential and clearCredential cannot be used together');
    }

    const objectId = idFilter(id);
    if (!objectId) {
      return null;
    }
    const profile = await profiles()
      .findOne({ ...scopeFilter(scope), ...objectId })
      .select('+credentialEncrypted');
    if (!profile) {
      return null;
    }

    let changed = false;
    let runtimeChanged = false;
    let credentialChanged = false;

    // Legacy clients may still submit name, but model is authoritative.
    if (hasOwn(input, 'provider') && input.provider !== profile.provider) {
      profile.provider = input.provider!;
      changed = true;
      runtimeChanged = true;
    }
    if (hasOwn(input, 'baseUrl')) {
      const baseUrl = normalizeEmbeddingProfileBaseUrl(input.baseUrl!);
      if (baseUrl !== profile.baseUrl) {
        profile.baseUrl = baseUrl;
        changed = true;
        runtimeChanged = true;
      }
    }
    if (hasOwn(input, 'model')) {
      const model = input.model?.trim();
      if (model !== undefined) {
        if (model !== profile.model) {
          profile.set('model', model);
          changed = true;
          runtimeChanged = true;
        }
        if (profile.name !== model) {
          profile.name = model;
          changed = true;
        }
      }
    }
    if (hasOwn(input, 'dimensions')) {
      const dimensions = input.dimensions ?? null;
      if ((profile.dimensions ?? null) !== dimensions) {
        profile.dimensions = dimensions;
        changed = true;
        runtimeChanged = true;
      }
    }

    if (input.credential !== undefined) {
      profile.credentialEncrypted = await encryptV2(input.credential);
      changed = true;
      credentialChanged = true;
    } else if (input.clearCredential === true && profile.credentialEncrypted) {
      profile.credentialEncrypted = undefined;
      changed = true;
      credentialChanged = true;
    }

    if (!changed) {
      return toDTO(profile);
    }

    if (runtimeChanged) {
      profile.embeddingFingerprint = computeEmbeddingFingerprint({
        provider: profile.provider,
        baseUrl: profile.baseUrl,
        model: profile.model,
        dimensions: profile.dimensions ?? null,
      });
    }
    if (runtimeChanged || credentialChanged) {
      profile.configVersion += 1;
      profile.status = 'UNVERIFIED';
      profile.lastTestedAt = null;
      profile.runtimeHealth = 'UNKNOWN';
      profile.lastRuntimeErrorCode = null;
      profile.lastRuntimeFailedAt = null;
      profile.lastRuntimeSucceededAt = null;
    }

    await profile.save();
    return toDTO(profile);
  }

  async function deleteEmbeddingProfile(
    scope: EmbeddingProfileOwnerScope,
    id: string,
  ): Promise<boolean> {
    const objectId = idFilter(id);
    if (!objectId) {
      return false;
    }
    const result = await profiles().deleteOne({ ...scopeFilter(scope), ...objectId });
    return result.deletedCount === 1;
  }

  async function getPlatformEmbeddingProfile(id: string): Promise<EmbeddingProfileDTO | null> {
    const objectId = idFilter(id);
    if (!objectId) return null;
    const profile = await runAsSystem(async () =>
      profiles()
        .findOne({ ...objectId, scope: 'PLATFORM_MANAGED' })
        .lean<IEmbeddingProfileDocument>(),
    );
    return profile ? toDTO(profile) : null;
  }

  return {
    createEmbeddingProfile,
    listEmbeddingProfiles,
    getEmbeddingProfile,
    getEmbeddingProfileForTest,
    completeEmbeddingProfileTest,
    updateEmbeddingProfile,
    deleteEmbeddingProfile,
    getPlatformEmbeddingProfile,
  };
}

export type EmbeddingProfileMethods = {
  createEmbeddingProfile: (
    scope: EmbeddingProfileOwnerScope,
    input: CreateEmbeddingProfileInput,
  ) => Promise<EmbeddingProfileDTO>;
  listEmbeddingProfiles: (scope: EmbeddingProfileOwnerScope) => Promise<EmbeddingProfileDTO[]>;
  getEmbeddingProfile: (
    scope: EmbeddingProfileOwnerScope,
    id: string,
  ) => Promise<EmbeddingProfileDTO | null>;
  getEmbeddingProfileForTest: (
    scope: EmbeddingProfileOwnerScope,
    id: string,
  ) => Promise<EmbeddingProfileTestConfig | null>;
  completeEmbeddingProfileTest: (
    scope: EmbeddingProfileOwnerScope,
    id: string,
    input: CompleteEmbeddingProfileTestInput,
  ) => Promise<EmbeddingProfileDTO | null>;
  updateEmbeddingProfile: (
    scope: EmbeddingProfileOwnerScope,
    id: string,
    input: UpdateEmbeddingProfileInput,
  ) => Promise<EmbeddingProfileDTO | null>;
  deleteEmbeddingProfile: (scope: EmbeddingProfileOwnerScope, id: string) => Promise<boolean>;
  getPlatformEmbeddingProfile: (id: string) => Promise<EmbeddingProfileDTO | null>;
};
