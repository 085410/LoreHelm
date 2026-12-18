import { publicMarketsEnabled } from '../plugins/policy';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { createCloudModels } from '@lorehelm/data-schemas';
import { cloudListingSchema, cloudCatalogEntrySchema } from '@lorehelm/data-provider';
import type {
  CloudListing,
  CloudMarketPage,
  CloudListingDetail,
  CloudCatalogEntry,
  CloudHostingFilter,
} from '@lorehelm/data-provider';
import { cloudJson } from './http';
import { admitRemote, remoteMetadata } from './admission';
import { CloudError, cloudError } from './errors';
import { allowedDocumentImage, prepareDocument } from './document';
import { CloudImages } from './images';

const text = z.string().catch('');
const admissionVersion = 2;
const msItem = z.object({
  id: z.string(),
  name: text,
  description: text,
  author: text,
  categories: z.array(z.string()).max(20).catch([]),
  logo_url: z.string().catch(''),
  publisher: text,
  tags: z.array(z.string()).catch([]),
  is_hosted: z.boolean().optional(),
  view_count: z.number().nonnegative().optional(),
  operational_urls: z.array(z.object({ url: z.string() })).optional(),
});
const msSchema = z.object({
  success: z.boolean(),
  data: z.object({
    mcp_server_list: z.array(msItem).max(20),
    total_count: z.number().int().nonnegative(),
  }),
});
type Entry = {
  listing: CloudCatalogEntry;
  endpoint?: string;
  imageSources: Record<string, string>;
};
const id = (provider: string, upstream: string, endpoint: string) =>
  createHash('sha256')
    .update(JSON.stringify([provider, upstream, endpoint]))
    .digest('hex')
    .slice(0, 32);
export class CloudMarket {
  private readonly caches: Map<string, { page: CloudMarketPage; expires: number }> = new Map();
  private readonly pending: Map<string, Promise<CloudMarketPage>> = new Map();
  private readonly models: ReturnType<typeof createCloudModels>;
  constructor(mongoose: typeof import('mongoose')) {
    this.models = createCloudModels(mongoose);
  }

  async search(
    search = '',
    page = 1,
    signal?: AbortSignal,
    category = '',
    hosting: CloudHostingFilter = 'all',
  ): Promise<CloudMarketPage> {
    if (!publicMarketsEnabled()) throw new CloudError('CLOUD_MARKET_RETIRED', 410);
    if (page > 5) throw new CloudError('CLOUD_PAGE_LIMIT');
    const provider = 'modelscope';
    const key = JSON.stringify(['modelscope-directory-v2', search, page, category, hosting]);
    let cached = this.caches.get(key);
    if (!cached) {
      const saved = await this.models.pages.findOne({ key, expiresAt: { $gt: new Date() } }).lean();
      if (saved) cached = { page: saved.page, expires: saved.freshUntil.getTime() };
    }
    if (cached && cached.expires > Date.now()) return this.overlay(cached.page);
    const active = this.pending.get(key);
    if (active) return active;
    const task = this.fetch(search, page, signal, category, hosting)
      .then(async (result) => {
        if (this.caches.size >= 100) this.caches.delete(this.caches.keys().next().value!);
        this.caches.set(key, { page: result, expires: Date.now() + 60 * 60 * 1000 });
        await this.models.pages.updateOne(
          { key },
          {
            $set: {
              key,
              page: JSON.parse(JSON.stringify(result)),
              freshUntil: new Date(Date.now() + 60 * 60_000),
              expiresAt: new Date(Date.now() + 7 * 86400_000),
            },
          },
          { upsert: true },
        );
        return result;
      })
      .catch((error): CloudMarketPage => {
        const usable = cached?.page.cache !== 'UNAVAILABLE' ? cached?.page : undefined;
        const result: CloudMarketPage = {
          ...(usable ?? { provider, page, listings: [], hasMore: false, limited: true }),
          cache: usable ? 'STALE' : 'UNAVAILABLE',
          error: cloudError(error).code,
        };
        if (this.caches.size >= 100) this.caches.delete(this.caches.keys().next().value!);
        this.caches.set(key, { page: result, expires: Date.now() + 15_000 });
        return result;
      })
      .finally(() => this.pending.delete(key));
    this.pending.set(key, task);
    return this.overlay(await task);
  }

  private async overlay(page: CloudMarketPage): Promise<CloudMarketPage> {
    const rows = await this.models.listings
      .find({
        key: { $in: page.listings.map((listing) => listing.id) },
        admissionVersion,
        admissionFreshUntil: { $gt: new Date() },
      })
      .select('key listing')
      .lean();
    const known = new Map(rows.map((row) => [row.key, row.listing]));
    return {
      ...page,
      listings: page.listings.map(
        (listing) => (known.get(listing.id) as CloudCatalogEntry | undefined) ?? listing,
      ),
    };
  }

  private async fetch(
    search: string,
    page: number,
    signal?: AbortSignal,
    category = '',
    hosting: CloudHostingFilter = 'all',
  ): Promise<CloudMarketPage> {
    const provider = 'modelscope';
    const entries: Entry[] = [];
    const data = msSchema.parse(
      await cloudJson(
        'https://modelscope.cn/openapi/v1/mcp/servers',
        {
          search,
          page_number: page,
          page_size: 20,
          ...(category || hosting !== 'all'
            ? {
                filter: {
                  ...(category ? { category } : {}),
                  ...(hosting !== 'all' ? { is_hosted: hosting === 'hosted' } : {}),
                },
              }
            : {}),
        },
        signal,
      ),
    );
    if (!data.success) throw new CloudError('CLOUD_MARKET_UNAVAILABLE', 503);
    for (const item of data.data.mcp_server_list) {
      if (
        !/^@?[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/.test(item.id) ||
        item.id.split('/').some((part) => ['.', '..'].includes(part))
      )
        continue;
      const amap = item.id === '@amap/amap-maps' && item.publisher === '@amap/amap-maps';
      const endpoint = amap ? 'https://mcp.amap.com/mcp' : undefined;
      const key = id(provider, item.id, endpoint ?? '');
      const icon = allowedDocumentImage(item.logo_url, 'https://modelscope.cn/');
      const sourceUrl = `https://modelscope.cn/mcp/servers/${item.id.split('/').map(encodeURIComponent).join('/')}`;
      const template = amap
        ? {
            documentationUrl: 'https://lbs.amap.com/api/mcp-server/gettingstarted',
            termsUrl: 'https://lbs.amap.com/pages/terms/',
            fields: [
              {
                key: 'apiKey',
                label: 'AMAP_MAPS_API_KEY',
                required: true,
                secret: true,
                location: 'query',
                name: 'key',
                prefix: '',
              },
            ],
          }
        : {};
      let classifiedHosting: CloudCatalogEntry['hosting'] = hosting === 'all' ? 'unknown' : hosting;
      if (item.is_hosted != null) classifiedHosting = item.is_hosted ? 'hosted' : 'local';
      if (amap) classifiedHosting = 'hosted';
      let availability: CloudCatalogEntry['availability'] = 'UNVERIFIED';
      if (classifiedHosting === 'local') availability = 'LOCAL_ONLY';
      if (amap) availability = 'CONNECTABLE';
      entries.push({
        endpoint,
        imageSources: icon ? { icon } : {},
        listing: cloudCatalogEntrySchema.parse({
          id: key,
          provider,
          upstreamId: item.id,
          name: (item.name || item.id.split('/')[1]).slice(0, 160),
          publisher: (item.author || item.publisher.split('/')[0] || item.id.split('/')[0])
            .replace(/^@/, '')
            .slice(0, 200),
          description: item.description.slice(0, 2000),
          categories: item.categories,
          tags: item.tags.slice(0, 20).map((tag) => tag.slice(0, 100)),
          views: item.view_count,
          iconUrl: icon ? `/api/cloud-mcp/market/${key}/images/icon` : undefined,
          sourceUrl,
          hosting: classifiedHosting,
          transport: amap ? 'streamable-http' : 'unknown',
          availability,
          admissionReason: amap ? undefined : 'DETAIL_REQUIRED',
          auth: amap ? 'fields' : 'external',
          fields: [],
          provenance: amap ? 'PROVIDER_DOCUMENTATION' : 'UPSTREAM_CATALOG',
          fetchedAt: new Date().toISOString(),
          ...template,
        }),
      });
    }
    const known = await this.models.listings
      .find({
        key: { $in: entries.map((entry) => entry.listing.id) },
        admissionVersion,
        admissionFreshUntil: { $gt: new Date() },
      })
      .select('key listing')
      .lean();
    const resolved = new Map(known.map((row) => [row.key, row.listing]));
    for (const entry of entries) {
      const previous = resolved.get(entry.listing.id);
      if (previous) entry.listing = cloudCatalogEntrySchema.parse(previous);
    }
    // Directory visibility is independent of connection admission. Operational URLs are never cached.
    for (const entry of entries)
      await this.models.listings.updateOne(
        { key: entry.listing.id },
        {
          $set: {
            key: entry.listing.id,
            listing: JSON.parse(JSON.stringify(entry.listing)),
            ...(entry.endpoint ? { endpoint: entry.endpoint } : {}),
            imageSources: entry.imageSources ?? {},
            expiresAt: new Date(Date.now() + 24 * 3600_000),
          },
        },
        { upsert: true },
      );
    return {
      provider,
      page,
      listings: entries.map((entry) => entry.listing),
      hasMore: page < 5 && page * 20 < data.data.total_count,
      total: data.data.total_count,
      pageSize: 20,
      pageCount: Math.min(5, Math.ceil(data.data.total_count / 20)),
      hosting,
      cache: 'FRESH',
      fetchedAt: new Date().toISOString(),
      limited: true,
    };
  }

  private readonly images = new CloudImages();
  private readonly detailPending = new Map<string, Promise<CloudListingDetail>>();

  async detail(key: string, signal?: AbortSignal): Promise<CloudListingDetail> {
    if (!publicMarketsEnabled()) throw new CloudError('CLOUD_MARKET_RETIRED', 410);
    const row = await this.models.listings.findOne({ key }).select('+document').lean();
    if (!row || row.listing.provider !== 'modelscope')
      throw new CloudError('CLOUD_LISTING_EXPIRED', 404);
    if (
      row.admissionVersion === admissionVersion &&
      row.admissionFreshUntil &&
      row.admissionFreshUntil > new Date() &&
      row.document?.fetchedAt &&
      Date.parse(row.document.fetchedAt) > Date.now() - 3600_000
    )
      return { listing: row.listing, document: row.document };
    const pending = this.detailPending.get(key);
    if (pending) return pending;
    const task = (async (): Promise<CloudListingDetail> => {
      try {
        // Only persisted catalog identifiers; callers cannot supply document URLs.
        if (!/^@?[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/.test(row.listing.upstreamId))
          throw new CloudError('CLOUD_DOCUMENT_UNAVAILABLE');
        const raw = z
          .object({
            success: z.literal(true),
            data: msItem.merge(remoteMetadata).extend({
              readme: z
                .string()
                .max(256 * 1024)
                .nullish(),
            }),
          })
          .parse(
            await cloudJson(
              `https://modelscope.cn/openapi/v1/mcp/servers/${row.listing.upstreamId.split('/').map(encodeURIComponent).join('/')}`,
              undefined,
              signal,
            ),
          );
        if (
          raw.data.id !== row.listing.upstreamId ||
          (raw.data.id === '@amap/amap-maps' && raw.data.author !== 'amap')
        )
          throw new CloudError('CLOUD_DOCUMENT_UNAVAILABLE');
        let hosting = 'hosting' in row.listing ? row.listing.hosting : 'unknown';
        if (raw.data.is_hosted != null) hosting = raw.data.is_hosted ? 'hosted' : 'local';
        const catalog = cloudCatalogEntrySchema.parse({ ...row.listing, hosting });
        const admission =
          catalog.upstreamId === '@amap/amap-maps' ? undefined : admitRemote(catalog, raw.data);
        const { endpoint, ...publicAdmission } = admission ?? {};
        const listing = cloudCatalogEntrySchema.parse({
          ...catalog,
          ...publicAdmission,
          admissionReason: admission?.admissionReason,
        });
        const prepared = prepareDocument(
          raw.data.id,
          row.listing.sourceUrl,
          raw.data.readme ?? undefined,
        );
        const images = Object.fromEntries(
          Object.entries(prepared.document.images).map(([url, imageId]) => [
            url,
            `/api/cloud-mcp/market/${key}/images/${imageId}`,
          ]),
        );
        const document = { ...prepared.document, images };
        await this.models.listings.updateOne(
          { key },
          {
            $set: {
              document: JSON.parse(JSON.stringify(document)),
              admissionVersion,
              admissionFreshUntil: new Date(Date.now() + 3600_000),
              ...(endpoint ? { endpoint } : {}),
              listing: JSON.parse(JSON.stringify(listing)),
              ...Object.fromEntries(
                Object.entries(prepared.assets).map(([imageId, url]) => [
                  `imageSources.${imageId}`,
                  url,
                ]),
              ),
            },
            ...(admission && !endpoint ? { $unset: { endpoint: 1 } } : {}),
          },
        );
        return { listing, document };
      } catch {
        return {
          listing: cloudCatalogEntrySchema.parse({
            ...row.listing,
            admissionReason: 'DETAIL_UNAVAILABLE',
          }),
          document: {
            status: 'UNAVAILABLE',
            sourceUrl: row.listing.sourceUrl,
            method: 'MODELSCOPE_DETAIL_GET',
            images: {},
          },
        };
      }
    })().finally(() => this.detailPending.delete(key));
    this.detailPending.set(key, task);
    return task;
  }

  async image(key: string, imageId: string, signal?: AbortSignal): Promise<Buffer> {
    if (!publicMarketsEnabled()) throw new CloudError('CLOUD_MARKET_RETIRED', 410);
    const row = await this.models.listings
      .findOne({ key, expiresAt: { $gt: new Date() }, 'listing.provider': 'modelscope' })
      .select('+imageSources')
      .lean();
    const url = row?.imageSources?.[imageId];
    if (!url) throw new CloudError('CLOUD_IMAGE_UNAVAILABLE', 404);
    return this.images.get(url, imageId === 'icon', signal);
  }

  async catalog(key: string): Promise<CloudCatalogEntry> {
    if (!publicMarketsEnabled()) throw new CloudError('CLOUD_MARKET_RETIRED', 410);
    const row = await this.models.listings.findOne({ key, expiresAt: { $gt: new Date() } }).lean();
    if (!row || row.listing.provider !== 'modelscope')
      throw new CloudError('CLOUD_LISTING_EXPIRED', 404);
    return cloudCatalogEntrySchema.parse(row.listing);
  }

  async listing(key: string): Promise<{ key: string; listing: CloudListing; endpoint: string }> {
    if (!publicMarketsEnabled()) throw new CloudError('CLOUD_MARKET_RETIRED', 410);
    const current = await this.models.listings
      .findOne({ key, expiresAt: { $gt: new Date() } })
      .lean();
    if (
      current &&
      (!('availability' in current.listing) ||
        current.listing.availability !== 'CONNECTABLE' ||
        current.admissionVersion === admissionVersion)
    )
      await this.detail(key);
    const entry = await this.models.listings
      .findOne({ key, expiresAt: { $gt: new Date() } })
      .select('+endpoint')
      .lean();
    if (!entry || entry.listing.provider !== 'modelscope')
      throw new CloudError('CLOUD_LISTING_EXPIRED', 404);
    const listing = cloudListingSchema.safeParse(entry.listing);
    if (
      !listing.success ||
      !entry.endpoint ||
      ('availability' in entry.listing && entry.listing.availability !== 'CONNECTABLE')
    )
      throw new CloudError('CLOUD_SERVICE_UNSUPPORTED', 400);
    return { key: entry.key, listing: listing.data, endpoint: entry.endpoint };
  }
}
