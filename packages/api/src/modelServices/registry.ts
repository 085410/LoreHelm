import { z } from 'zod';
import { modelMetadataSchema } from '@lorehelm/data-provider';
import type { TModelCapability, TModelMetadata } from '@lorehelm/data-provider';
import snapshot from './catalog/models.json';

const capabilitySchema = z
  .object({
    reasoning: z.boolean().optional(),
    tools: z.boolean().optional(),
    vision: z.boolean().optional(),
    audio: z.boolean().optional(),
    video: z.boolean().optional(),
    embedding: z.boolean().optional(),
    rerank: z.boolean().optional(),
  })
  .strict();
const catalogSchema = z
  .object({
    version: z.literal(1),
    generatedAt: z.string().datetime(),
    sources: z
      .array(
        z
          .object({
            url: z.enum(['https://models.dev/models.json', 'https://models.dev/api.json']),
            sha256: z.string().regex(/^[a-f0-9]{64}$/),
            bytes: z
              .number()
              .int()
              .positive()
              .max(32 * 1024 * 1024),
          })
          .strict(),
      )
      .length(2),
    counts: z
      .object({
        canonicalModels: z.number().int().min(100),
        providers: z.number().int().min(10),
        providerModels: z.number().int().min(1000).max(100000),
        identities: z.number().int().positive(),
        rejectedCanonicalMappings: z.number().int().nonnegative(),
      })
      .strict(),
    models: z
      .array(
        z
          .object({
            id: z.string().min(1).max(256),
            canonical: z.boolean(),
            aliases: z.array(z.string().min(1).max(256)),
            capabilities: capabilitySchema,
            reference: z.enum(['https://models.dev/models.json', 'https://models.dev/api.json']),
          })
          .strict(),
      )
      .min(1000),
  })
  .strict();

const catalog = catalogSchema.parse(snapshot);
type CatalogEntry = (typeof catalog.models)[number];
const entries = new Map<string, CatalogEntry>();
const canonicalAliases = new Map<string, Set<CatalogEntry>>();
const aliases = new Map<string, Set<CatalogEntry>>();
const namespaces: ReadonlyMap<string, string> = new Map([
  ['deepseek-ai', 'deepseek'],
  ['qwen', 'alibaba'],
  ['z-ai', 'zhipuai'],
  ['zai', 'zhipuai'],
  ['bytedance', 'bytedance-seed'],
  ['meta-llama', 'meta'],
]);
const aggregators = new Set([
  'openrouter',
  'siliconflow',
  'together',
  'togetherai',
  'novita',
  'novita-ai',
  'fireworks',
  'deepinfra',
  'baishan',
  'cherryin',
  'volcengine',
]);
const unsafe = new Set(['__proto__', 'prototype', 'constructor']);

function normalize(value: string): string | undefined {
  if (value.length > 256) return;
  const normalized = value.trim().toLowerCase().replaceAll('_', '-');
  if (
    !normalized ||
    /[\s\\?#]/.test(normalized) ||
    normalized.split('/').some((part) => !part || unsafe.has(part))
  )
    return;
  const [namespace, ...tail] = normalized.split('/');
  return tail.length ? [namespaces.get(namespace) ?? namespace, ...tail].join('/') : namespace;
}

for (const entry of catalog.models) {
  entries.set(entry.id, entry);
  for (const alias of entry.aliases) {
    const normalized = normalize(alias);
    if (!normalized) continue;
    const matches = aliases.get(normalized) ?? new Set<CatalogEntry>();
    matches.add(entry);
    aliases.set(normalized, matches);
    if (!entry.canonical || ![entry.id, entry.id.split('/').at(-1)].includes(alias)) continue;
    const canonical = canonicalAliases.get(normalized) ?? new Set<CatalogEntry>();
    canonical.add(entry);
    canonicalAliases.set(normalized, canonical);
  }
}

export const modelRegistryInfo: Readonly<{
  generatedAt: string;
  sources: typeof catalog.sources;
  counts: typeof catalog.counts;
}> = {
  generatedAt: catalog.generatedAt,
  sources: catalog.sources,
  counts: catalog.counts,
};

function match(id: string): CatalogEntry | undefined {
  const exact = entries.get(id);
  if (exact) return exact;
  const candidates = canonicalAliases.get(id) ?? aliases.get(id);
  if (candidates?.size === 1) return candidates.values().next().value;
}

/** Model identity supplements native capability labels, never endpoint limits or protocol selection. */
export function lookupModelRegistry(
  modelId: string,
  identity?: string,
): TModelMetadata | undefined {
  let requested = normalize(identity ?? modelId);
  if (!requested || /^ep-/.test(requested)) return;
  let entry = match(requested);
  for (let depth = 0; !entry && depth < 3; depth++) {
    const [prefix, ...tail] = requested.split('/');
    if (!aggregators.has(prefix) || tail.length === 0) break;
    requested = normalize(tail.join('/'));
    if (!requested || /^ep-/.test(requested)) return;
    entry = match(requested);
  }
  if (!entry) return;
  const capabilities: TModelMetadata['capabilities'] = {};
  for (const [key, supported] of Object.entries(entry.capabilities)) {
    capabilities[key as TModelCapability] = {
      supported,
      source: 'CATALOG',
      reference: entry.reference,
    };
  }
  return modelMetadataSchema.parse({
    capacities: {},
    capabilities,
    checkedAt: catalog.generatedAt,
  });
}
