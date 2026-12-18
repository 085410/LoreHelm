import { publicMarketsEnabled } from './policy';
import { z } from 'zod';
import {
  pluginFileSchema,
  pluginSlugSchema,
  pluginVersionSchema,
  pluginMarketSortSchema,
} from '@lorehelm/data-provider';
import type {
  PluginCategory,
  PluginManifest,
  PluginMarketDetail,
  PluginMarketItem,
  PluginMarketPage,
  PluginSearch,
} from '@lorehelm/data-provider';
import type { PluginTransport } from './http';
import { PluginError } from './errors';
import { skillHubGet } from './http';
import { sha256 } from './archive';

const text = z
  .string()
  .nullish()
  .transform((v) => (v ?? '').slice(0, 2000));
const icon = z.string().nullish().catch(undefined);
const count = z
  .number()
  .int()
  .nonnegative()
  .max(Number.MAX_SAFE_INTEGER)
  .nullish()
  .catch(undefined);
const timestamp = z.number().int().nonnegative().max(8.64e15).nullish().catch(undefined);
const MARKET_CACHE_MS = 30_000;
const ICON_HOSTS = new Set([
  'cloudcache.tencent-cloud.com',
  'skillhub-1388575217.cos.accelerate.myqcloud.com',
  'avatars.githubusercontent.com',
]);
function iconUrl(value?: string | null): string | undefined {
  if (!value || value.length > 2048) return undefined;
  try {
    const url = new URL(value);
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.port ||
      !ICON_HOSTS.has(url.hostname)
    )
      return undefined;
    return url.href;
  } catch {
    return undefined;
  }
}
const listItem = z.object({
  slug: pluginSlugSchema,
  name: text,
  description: text,
  description_zh: text,
  ownerName: text,
  category: text,
  version: pluginVersionSchema,
  source: text,
  iconUrl: icon,
  downloads: count,
  stars: count,
  updated_at: timestamp,
});
const envelope = z.object({
  code: z.number(),
  data: z.object({ total: z.number(), skills: z.array(listItem).max(100) }),
});
const detailSchema = z.object({
  skill: z.object({
    slug: pluginSlugSchema,
    displayName: text,
    summary: text,
    summary_zh: text,
    source: text,
    category: text,
    iconUrl: icon,
    stats: z.object({ downloads: count, stars: count }).nullish().catch(undefined),
    updatedAt: timestamp,
  }),
  latestVersion: z.object({ version: pluginVersionSchema }),
  owner: z.object({ handle: text, displayName: text, image: icon }),
});
const versionsSchema = z.object({
  slug: pluginSlugSchema,
  versions: z
    .array(z.object({ version: pluginVersionSchema, versionId: z.number(), changelog: text }))
    .max(2000),
});
const manifestSchema = z.object({
  version: pluginVersionSchema,
  files: z.array(pluginFileSchema).min(1).max(512),
  count: z.number().int().min(1).max(512),
});
export function normalizeMarketList(
  value: object,
  page: number,
  pageSize: number,
): PluginMarketPage {
  const parsed = envelope.safeParse(value);
  if (!parsed.success || parsed.data.code !== 0)
    throw new PluginError('MARKET_RESPONSE_INVALID', 502);
  return {
    page,
    pageSize,
    total: parsed.data.data.total,
    items: parsed.data.data.skills.map((s) => ({
      source: 'skillhub',
      externalId: s.slug,
      name: s.name || s.slug,
      description: s.description,
      descriptionZh: s.description_zh,
      publisher: s.ownerName,
      distributionSource: s.source,
      category: s.category,
      iconUrl: iconUrl(s.iconUrl),
      version: s.version,
      downloads: s.downloads ?? undefined,
      stars: s.stars ?? undefined,
      updatedAt: s.updated_at != null ? new Date(s.updated_at).toISOString() : undefined,
    })),
  };
}
export class SkillHubMarket {
  private cache = new Map<string, { until: number; fetchedAt: number; bytes: Buffer }>();
  constructor(private readonly transport: PluginTransport = skillHubGet) {}
  private async json<T>(
    path: string,
    decode: (value: object, fetchedAt: number) => T,
    signal?: AbortSignal,
  ): Promise<T> {
    signal?.throwIfAborted();
    const saved = this.cache.get(path);
    let bytes = saved && saved.until > Date.now() ? saved.bytes : undefined;
    let fetchedAt = saved?.fetchedAt ?? Date.now();
    if (!bytes) {
      bytes = await this.transport('https://api.skillhub.cn' + path, signal);
      fetchedAt = Date.now();
    }
    let value: object;
    try {
      value = JSON.parse(bytes.toString('utf8')) as object;
    } catch {
      throw new PluginError('MARKET_RESPONSE_INVALID', 502);
    }
    const result = decode(value, fetchedAt);
    if (!saved || saved.until <= Date.now()) {
      if (this.cache.size >= 64) this.cache.delete(this.cache.keys().next().value!);
      this.cache.set(path, { until: fetchedAt + MARKET_CACHE_MS, fetchedAt, bytes });
    }
    return result;
  }

  async search(input: PluginSearch, signal?: AbortSignal): Promise<PluginMarketPage> {
    if (!publicMarketsEnabled()) throw new PluginError('PLUGIN_MARKET_RETIRED', 410);
    const page = Math.max(1, Math.min(10000, input.page ?? 1));
    const pageSize = Math.max(1, Math.min(40, input.pageSize ?? 20));
    const query = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
    query.set('sortBy', pluginMarketSortSchema.default('updated_at').parse(input.sortBy));
    query.set('order', 'desc');
    if (input.keyword) query.set('keyword', input.keyword.slice(0, 160));
    if (input.category) query.set('category', input.category.slice(0, 100));
    return this.json(
      '/api/skills?' + query,
      (value, fetchedAt) => ({
        ...normalizeMarketList(value, page, pageSize),
        fetchedAt: new Date(fetchedAt).toISOString(),
      }),
      signal,
    );
  }

  async categories(signal?: AbortSignal): Promise<PluginCategory[]> {
    if (!publicMarketsEnabled()) throw new PluginError('PLUGIN_MARKET_RETIRED', 410);
    return this.json(
      '/api/v1/categories',
      (value) => {
        const result = z
          .object({ items: z.array(z.object({ key: text, name: text, nameEn: text })).max(100) })
          .safeParse(value);
        if (!result.success) throw new PluginError('MARKET_RESPONSE_INVALID', 502);
        return result.data.items;
      },
      signal,
    );
  }

  async detail(slug: string, signal?: AbortSignal): Promise<PluginMarketDetail> {
    if (!publicMarketsEnabled()) throw new PluginError('PLUGIN_MARKET_RETIRED', 410);
    pluginSlugSchema.parse(slug);
    const base = '/api/v1/skills/' + encodeURIComponent(slug);
    const [detail, versions] = await Promise.all([
      this.json(
        base,
        (value) => {
          const result = detailSchema.safeParse(value);
          if (!result.success || result.data.skill.slug !== slug)
            throw new PluginError('MARKET_RESPONSE_INVALID', 502);
          return result.data;
        },
        signal,
      ),
      this.json(
        base + '/versions',
        (value) => {
          const result = versionsSchema.safeParse(value);
          if (!result.success || result.data.slug !== slug)
            throw new PluginError('MARKET_RESPONSE_INVALID', 502);
          return result.data;
        },
        signal,
      ),
    ]);
    const s = detail.skill;
    const item: PluginMarketItem = {
      source: 'skillhub',
      externalId: slug,
      name: s.displayName || slug,
      description: s.summary,
      descriptionZh: s.summary_zh,
      publisher: detail.owner.displayName || detail.owner.handle,
      distributionSource: s.source,
      category: s.category,
      iconUrl: iconUrl(s.iconUrl) ?? iconUrl(detail.owner.image),
      version: detail.latestVersion.version,
      downloads: s.stats?.downloads ?? undefined,
      stars: s.stats?.stars ?? undefined,
      updatedAt: s.updatedAt != null ? new Date(s.updatedAt).toISOString() : undefined,
    };
    return { item, versions: versions.versions };
  }

  async manifest(slug: string, version: string, signal?: AbortSignal): Promise<PluginManifest> {
    if (!publicMarketsEnabled()) throw new PluginError('PLUGIN_MARKET_RETIRED', 410);
    pluginSlugSchema.parse(slug);
    pluginVersionSchema.parse(version);
    return this.json(
      '/api/v1/skills/' + encodeURIComponent(slug) + '/files?' + new URLSearchParams({ version }),
      (value) => {
        const parsed = manifestSchema.safeParse(value);
        if (!parsed.success) throw new PluginError('MANIFEST_INVALID', 502);
        if (parsed.data.version !== version) throw new PluginError('VERSION_MISMATCH', 409);
        if (parsed.data.count !== parsed.data.files.length)
          throw new PluginError('MANIFEST_INVALID', 502);
        return parsed.data;
      },
      signal,
    );
  }

  async download(slug: string, version: string, signal?: AbortSignal): Promise<Buffer> {
    if (!publicMarketsEnabled()) throw new PluginError('PLUGIN_MARKET_RETIRED', 410);
    pluginSlugSchema.parse(slug);
    pluginVersionSchema.parse(version);
    return this.transport(
      'https://api.skillhub.cn/api/v1/download?' + new URLSearchParams({ slug, version }),
      signal,
      20 * 1024 * 1024,
    );
  }

  async preview(
    slug: string,
    version: string,
    signal?: AbortSignal,
  ): Promise<{ manifest: PluginManifest; body: string }> {
    if (!publicMarketsEnabled()) throw new PluginError('PLUGIN_MARKET_RETIRED', 410);
    const manifest = await this.manifest(slug, version, signal);
    const expected = manifest.files.find((f) => f.path === 'SKILL.md');
    if (!expected || expected.size > 256 * 1024)
      throw new PluginError('SKILL_FILE_MISSING_OR_TOO_LARGE');
    const bytes = await this.transport(
      'https://api.skillhub.cn/api/v1/skills/' +
        encodeURIComponent(slug) +
        '/file?' +
        new URLSearchParams({ version, path: 'SKILL.md' }),
      signal,
      256 * 1024,
    );
    if (bytes.length !== expected.size || sha256(bytes) !== expected.sha256)
      throw new PluginError('FILE_DIGEST_MISMATCH');
    return { manifest, body: bytes.toString('utf8') };
  }
}
