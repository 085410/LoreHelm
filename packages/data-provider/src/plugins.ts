import { z } from 'zod';

export const pluginVersionSchema = z
  .string()
  .max(100)
  .regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/);
export const pluginSlugSchema = z
  .string()
  .min(1)
  .max(160)
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/);
export const pluginFileSchema = z.object({
  path: z.string().max(240),
  size: z.number().int().nonnegative(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
});
export const pluginRequirementsSchema = z.object({
  mode: z.enum(['INSTRUCTIONS', 'EXECUTION']),
  dependencies: z.array(z.string().max(200)).max(100),
  reasons: z.array(z.string().max(80)).max(20),
  compatible: z.boolean(),
  license: z.string().max(200).nullable(),
  licenseStatus: z.enum(['DECLARED', 'UNKNOWN']),
});
export type PluginRequirements = z.infer<typeof pluginRequirementsSchema>;
export type PluginFile = z.infer<typeof pluginFileSchema>;
export const pluginMarketSortSchema = z.enum(['updated_at', 'downloads', 'stars', 'score']);
export type PluginMarketSort = z.infer<typeof pluginMarketSortSchema>;
export interface PluginMarketItem {
  source: 'skillhub';
  externalId: string;
  name: string;
  description: string;
  descriptionZh?: string;
  publisher: string;
  distributionSource: string;
  category: string;
  iconUrl?: string;
  version: string;
  downloads?: number;
  stars?: number;
  updatedAt?: string;
}
export interface PluginMarketPage {
  items: PluginMarketItem[];
  total: number;
  page: number;
  pageSize: number;
  fetchedAt?: string;
}
export interface PluginCategory {
  key: string;
  name: string;
  nameEn: string;
}
export interface PluginVersion {
  version: string;
  versionId: number;
  changelog: string;
}
export interface PluginMarketDetail {
  item: PluginMarketItem;
  versions: PluginVersion[];
}
export interface PluginManifest {
  version: string;
  files: PluginFile[];
  count: number;
}
export interface PluginBackendStatus {
  codeExecutionAllowed: boolean;
  executionBackendReady: 'UNVERIFIED' | 'NOT_CONFIGURED' | 'READY' | 'UNAVAILABLE';
  profile?: string;
  imageId?: string;
  explicitBackend: boolean;
  reason: string;
}
export interface PluginInstallationView {
  id: string;
  revision: number;
  source: 'skillhub';
  externalId: string;
  name: string;
  description: string;
  publisher: string;
  distributionSource: string;
  version: string;
  digest: string;
  enabled: boolean;
  installationStatus: 'INSTALLED';
  runtimeStatus: 'INSTRUCTIONS_READY' | 'EXECUTION_READY' | 'BLOCKED';
  pluginDependenciesReady: 'READY' | 'UNVERIFIED';
  requirements: PluginRequirements;
  files: PluginFile[];
  verification: 'FILES_VERIFIED';
  signatureStatus: 'NOT_VERIFIED';
  backend: PluginBackendStatus;
  updatedAt: string;
}
export interface PluginInventory {
  total: number;
  installations: PluginInstallationView[];
  backend: PluginBackendStatus;
}
export type PluginInstallationSummary = Pick<
  PluginInstallationView,
  'externalId' | 'version' | 'enabled' | 'runtimeStatus'
>;
export interface PluginSearch {
  keyword?: string;
  category?: string;
  page?: number;
  pageSize?: number;
  sortBy?: PluginMarketSort;
}
export const pluginAuditSchema = z.object({
  source: z.literal('PERSONAL_PLUGIN'),
  executionPhase: z
    .enum(['REQUESTED', 'STARTED', 'FINISHED'])
    .nullish()
    .transform((value) => value ?? undefined),
  profile: z
    .string()
    .max(80)
    .nullish()
    .transform((value) => value ?? undefined),
  imageId: z
    .string()
    .regex(/^sha256:[a-f0-9]{64}$/)
    .nullish()
    .transform((value) => value ?? undefined),
  outputs: z
    .array(
      z.object({
        fileId: z.string().uuid(),
        filename: z
          .string()
          .min(1)
          .max(200)
          .refine((name) => !/[\\/]/.test(name)),
      }),
    )
    .max(8)
    .nullish()
    .transform((value) => value ?? undefined),
  errorSummary: z
    .string()
    .max(1200)
    .nullish()
    .transform((value) => value ?? undefined),
  installationId: z.string().max(100),
  packageId: z
    .string()
    .max(100)
    .nullish()
    .transform((value) => value ?? undefined),
  version: z
    .string()
    .max(100)
    .nullish()
    .transform((value) => value ?? undefined),
  digest: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .nullish()
    .transform((value) => value ?? undefined),
  stage: z.enum([
    'CANDIDATE',
    'SELECTION',
    'ACTIVATION',
    'RESOURCE',
    'EXECUTION',
    'ARTIFACT',
    'DELIVERY',
  ]),
  reason: z
    .string()
    .max(80)
    .nullish()
    .transform((value) => value ?? undefined),
  jobId: z
    .string()
    .max(100)
    .nullish()
    .transform((value) => value ?? undefined),
});
export type PluginAudit = z.infer<typeof pluginAuditSchema>;
