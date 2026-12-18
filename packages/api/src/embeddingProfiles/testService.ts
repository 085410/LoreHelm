import { computeEmbeddingFingerprint, decryptV2 } from '@lorehelm/data-schemas';
import type {
  EmbeddingProfileMethods,
  EmbeddingProfileOwnerScope,
  EmbeddingProfileProvider,
} from '@lorehelm/data-schemas';
import { evaluateOutboundTarget } from '~/network/outboundPolicy';
import {
  EmbeddingProviderTestError,
  getEmbeddingProviderEndpoint,
  getEmbeddingProviderTestErrorMessage,
  isHardEmbeddingProviderError,
  probeEmbeddingProvider,
} from './providerProbe';
import type { EmbeddingProbeResult, EmbeddingProviderTestErrorCode } from './providerProbe';

export type EmbeddingProfileTestPrincipal = EmbeddingProfileOwnerScope & {
  role?: string;
};

export type EmbeddingProfileTestSuccess = {
  ok: true;
  status: 'READY';
  provider: EmbeddingProfileProvider;
  model: string;
  dimensions: number;
  latencyMs: number;
  lastTestedAt: Date;
  configVersion: number;
  embeddingFingerprint: string;
};

export type EmbeddingProfileTestFailure = {
  ok: false;
  status: 'ERROR';
  code: EmbeddingProviderTestErrorCode;
  message: string;
  lastTestedAt?: Date;
  configuredDimensions?: number;
  actualDimensions?: number;
};

export type EmbeddingProfileTestResult = EmbeddingProfileTestSuccess | EmbeddingProfileTestFailure;

export type EmbeddingProfileTestOutcome = {
  httpStatus: number;
  result: EmbeddingProfileTestResult;
};

export type EmbeddingProfileTestService = {
  testConnection: (
    principal: EmbeddingProfileTestPrincipal,
    profileId: string,
  ) => Promise<EmbeddingProfileTestOutcome | null>;
};

export type EmbeddingProfileOutboundPolicy = {
  allowedDomains?: string[] | null;
  allowedAddresses?: string[] | null;
};

type TestServiceMethods = Pick<
  EmbeddingProfileMethods,
  'getEmbeddingProfileForTest' | 'completeEmbeddingProfileTest'
>;

export type EmbeddingProfileTestServiceDependencies = TestServiceMethods & {
  resolveOutboundPolicy: (
    principal: EmbeddingProfileTestPrincipal,
  ) => Promise<EmbeddingProfileOutboundPolicy>;
  evaluateTarget?: typeof evaluateOutboundTarget;
  decryptCredential?: typeof decryptV2;
  probeProvider?: typeof probeEmbeddingProvider;
  now?: () => Date;
};

export function createEmbeddingProfileTestService(
  deps: EmbeddingProfileTestServiceDependencies,
): EmbeddingProfileTestService {
  const evaluateTarget = deps.evaluateTarget ?? evaluateOutboundTarget;
  const decryptCredential = deps.decryptCredential ?? decryptV2;
  const probeProvider = deps.probeProvider ?? probeEmbeddingProvider;
  const now = deps.now ?? (() => new Date());

  async function completeFailure(
    principal: EmbeddingProfileTestPrincipal,
    profileId: string,
    expectedConfigVersion: number,
    code: EmbeddingProviderTestErrorCode,
    currentStatus: 'UNVERIFIED' | 'READY' | 'ERROR',
    dimensions?: { configuredDimensions: number; actualDimensions: number },
  ): Promise<EmbeddingProfileTestOutcome> {
    const testedAt = now();
    const hardFailure = isHardEmbeddingProviderError(code);
    const updated = await deps.completeEmbeddingProfileTest(principal, profileId, {
      expectedConfigVersion,
      status: 'ERROR',
      testedAt,
      runtimeHealth: hardFailure ? 'ERROR' : 'DEGRADED',
      runtimeErrorCode: code,
      preserveProfileStatus: !hardFailure && currentStatus === 'READY',
    });
    if (!updated) {
      return {
        httpStatus: 200,
        result: {
          ok: false,
          status: 'ERROR',
          code: 'STALE_PROFILE_CONFIGURATION',
          message: getEmbeddingProviderTestErrorMessage('STALE_PROFILE_CONFIGURATION'),
        },
      };
    }
    return {
      httpStatus: code === 'NETWORK_POLICY_BLOCKED' ? 403 : 200,
      result: {
        ok: false,
        status: 'ERROR',
        code,
        message: getEmbeddingProviderTestErrorMessage(code),
        lastTestedAt: updated.lastTestedAt ?? testedAt,
        ...dimensions,
      },
    };
  }

  async function completeSuccess(
    principal: EmbeddingProfileTestPrincipal,
    profileId: string,
    profile: NonNullable<
      Awaited<ReturnType<EmbeddingProfileMethods['getEmbeddingProfileForTest']>>
    >,
    probe: EmbeddingProbeResult,
  ): Promise<EmbeddingProfileTestOutcome> {
    const discoveredDimensions = profile.dimensions == null;
    const testedAt = now();
    const updated = await deps.completeEmbeddingProfileTest(principal, profileId, {
      expectedConfigVersion: profile.configVersion,
      status: 'READY',
      testedAt,
      runtimeHealth: 'HEALTHY',
      runtimeErrorCode: null,
      ...(discoveredDimensions && {
        detectedDimensions: probe.dimensions,
        embeddingFingerprint: computeEmbeddingFingerprint({
          provider: profile.provider,
          baseUrl: profile.baseUrl,
          model: profile.model,
          dimensions: probe.dimensions,
        }),
      }),
    });
    if (!updated) {
      return {
        httpStatus: 200,
        result: {
          ok: false,
          status: 'ERROR',
          code: 'STALE_PROFILE_CONFIGURATION',
          message: getEmbeddingProviderTestErrorMessage('STALE_PROFILE_CONFIGURATION'),
        },
      };
    }
    return {
      httpStatus: 200,
      result: {
        ok: true,
        status: 'READY',
        provider: profile.provider,
        model: profile.model,
        dimensions: probe.dimensions,
        latencyMs: probe.latencyMs,
        lastTestedAt: updated.lastTestedAt ?? testedAt,
        configVersion: updated.configVersion,
        embeddingFingerprint: updated.embeddingFingerprint,
      },
    };
  }

  async function testConnection(
    principal: EmbeddingProfileTestPrincipal,
    profileId: string,
  ): Promise<EmbeddingProfileTestOutcome | null> {
    const profile = await deps.getEmbeddingProfileForTest(principal, profileId);
    if (!profile) {
      return null;
    }
    const endpoint = getEmbeddingProviderEndpoint(profile.provider, profile.baseUrl);

    let allowedAddresses: string[];
    try {
      const outboundPolicy = await deps.resolveOutboundPolicy(principal);
      allowedAddresses = outboundPolicy.allowedAddresses ?? [];
      await evaluateTarget({
        url: endpoint,
        endpointName: 'Embedding profile provider test',
        allowedDomains: outboundPolicy.allowedDomains,
        dynamicAllowedAddresses: allowedAddresses,
      });
    } catch {
      return await completeFailure(
        principal,
        profileId,
        profile.configVersion,
        'NETWORK_POLICY_BLOCKED',
        profile.status,
      );
    }

    let credential: string | undefined;
    try {
      credential = profile.credentialEncrypted
        ? await decryptCredential(profile.credentialEncrypted)
        : undefined;
    } catch {
      return await completeFailure(
        principal,
        profileId,
        profile.configVersion,
        'EMBEDDING_PROVIDER_TEMPORARY_FAILURE',
        profile.status,
      );
    }

    let probe: EmbeddingProbeResult;
    try {
      probe = await probeProvider({
        provider: profile.provider,
        endpoint,
        model: profile.model,
        dimensions: profile.dimensions,
        credential,
        allowedAddresses,
      });
    } catch (error) {
      const code =
        error instanceof EmbeddingProviderTestError
          ? error.code
          : 'EMBEDDING_PROVIDER_TEMPORARY_FAILURE';
      const dimensions =
        error instanceof EmbeddingProviderTestError &&
        error.configuredDimensions !== undefined &&
        error.actualDimensions !== undefined
          ? {
              configuredDimensions: error.configuredDimensions,
              actualDimensions: error.actualDimensions,
            }
          : undefined;
      return await completeFailure(
        principal,
        profileId,
        profile.configVersion,
        code,
        profile.status,
        dimensions,
      );
    }

    if (profile.dimensions != null && profile.dimensions !== probe.dimensions) {
      return await completeFailure(
        principal,
        profileId,
        profile.configVersion,
        'EMBEDDING_DIMENSION_MISMATCH',
        profile.status,
        {
          configuredDimensions: profile.dimensions,
          actualDimensions: probe.dimensions,
        },
      );
    }

    return await completeSuccess(principal, profileId, profile, probe);
  }

  return { testConnection };
}
