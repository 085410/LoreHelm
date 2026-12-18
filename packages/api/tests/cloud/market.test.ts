jest.mock('../../src/cloud/http', () => ({
  ...jest.requireActual('../../src/cloud/http'),
  cloudJson: jest.fn(),
  cloudFetch: jest.fn(),
}));
import mongoose from 'mongoose';
import net from 'node:net';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { CloudMarket } from '../../src/cloud/market';
import { cloudJson, cloudFetch } from '../../src/cloud/http';
import sharp from 'sharp';
import { createCloudModels } from '@lorehelm/data-schemas';
import { tenantStorage } from '@lorehelm/data-schemas';
import express from 'express';
import request from 'supertest';
import { CloudService } from '../../src/cloud/service';
import { createCloudRouter } from '../../src/cloud/routes';
let mongo: MongoMemoryServer;
beforeAll(async () => {
  process.env.MONGOMS_RUNTIME_DOWNLOAD = 'false';
  mongo = await MongoMemoryServer.create({ binary: { version: '8.2.1' } });
  await mongoose.connect(mongo.getUri());
}, 30000);
beforeEach(async () => {
  jest.clearAllMocks();
  await Promise.all(
    Object.values(createCloudModels(mongoose)).map((model) => model.deleteMany({})),
  );
});
afterAll(async () => {
  const port = mongo?.instanceInfo?.port;
  await mongoose.disconnect();
  await mongo?.stop();
  if (port) {
    const probe = net.createServer();
    await new Promise<void>((resolve, reject) => {
      probe.once('error', reject);
      probe.listen(port, '127.0.0.1', resolve);
    });
    await new Promise<void>((resolve) => probe.close(() => resolve()));
  }
});
const response = {
  success: true,
  data: {
    mcp_server_list: [
      {
        id: '@amap/amap-maps',
        publisher: '@amap/amap-maps',
        name: '高德地图',
        categories: ['location-services'],
        logo_url: 'https://resources.modelscope.cn/studio-cover-pre/icon.png',
      },
    ],
    total_count: 17,
  },
};
const detail = {
  success: true,
  data: {
    id: '@amap/amap-maps',
    name: '高德地图',
    author: 'amap',
    source_url: 'https://www.npmjs.com/package/@amap/amap-maps-mcp-server',
    categories: ['location-services'],
    logo_url: 'https://resources.modelscope.cn/studio-cover-pre/icon.png',
    readme:
      '## Actual-shaped README\n\n![diagram](https://a.amap.com/lbs/static/img/doc/example.png)',
  },
};
const ready = () => (cloudJson as jest.Mock).mockResolvedValueOnce(response);
test('authenticated image routes support private browser caching and conditional requests without becoming an open proxy', async () => {
  ready();
  const service = new CloudService(mongoose);
  const page = await service.market.search('高德');
  const key = page.listings[0].id;
  const png = await sharp({ create: { width: 512, height: 256, channels: 3, background: 'blue' } })
    .png()
    .toBuffer();
  (cloudFetch as jest.Mock).mockImplementation(
    async () => new Response(png, { headers: { 'content-type': 'image/png' } }),
  );
  const api = express();
  api.use((req, _res, next) => {
    if (req.get('authorization') !== 'Bearer fixture') return next();
    Object.assign(req, { user: { id: 'reader', tenantId: 'image-test' } });
    tenantStorage.run({ userId: 'reader', tenantId: 'image-test' }, next);
  });
  api.use(
    '/cloud',
    createCloudRouter(service, (_req, _res, next) => next()),
  );
  const path = `/cloud/market/${key}/images/icon`;
  await request(api).get(path).expect(401);
  const first = await request(api).get(path).set('Authorization', 'Bearer fixture').expect(200);
  expect(first.headers['cache-control']).toBe('private, max-age=3600');
  expect(first.headers.vary).toContain('Authorization');
  expect(first.headers['content-type']).toContain('image/png');
  expect(await sharp(first.body).metadata()).toMatchObject({ width: 128, height: 64 });
  expect(first.headers.etag).toBeTruthy();
  await request(api)
    .get(path)
    .set('Authorization', 'Bearer fixture')
    .set('If-None-Match', first.headers.etag)
    .expect(304);
  expect(cloudFetch).toHaveBeenCalledTimes(1);
  await request(api).get(path).set('If-None-Match', first.headers.etag).expect(401);
  await request(api)
    .get(`/cloud/market/${key}/images/arbitrary-url`)
    .set('Authorization', 'Bearer fixture')
    .expect(400);
  await service.models.listings.updateOne({ key }, { $set: { expiresAt: new Date(0) } });
  await request(api).get(path).set('Authorization', 'Bearer fixture').expect(404);
});
test('durable ModelScope page survives process-cache loss and upstream failure without becoming an empty market', async () => {
  ready();
  const first = await new CloudMarket(mongoose).search('高德');
  expect(first.cache).toBe('FRESH');
  expect(first.listings[0].categories).toEqual(['location-services']);
  expect(first.listings[0].iconUrl).toMatch(/\/images\/icon$/);
  await createCloudModels(mongoose).pages.updateMany({}, { $set: { freshUntil: new Date(0) } });
  (cloudJson as jest.Mock).mockRejectedValue(new Error('upstream unavailable'));
  const market = new CloudMarket(mongoose);
  const stale = await market.search('高德');
  expect(stale.cache).toBe('STALE');
  expect(stale.listings).toEqual(first.listings);
  expect(stale.error).toBe('CLOUD_REMOTE_UNAVAILABLE');
  const negative = await market.search('no-cache');
  expect(negative.cache).toBe('UNAVAILABLE');
  const calls = (cloudJson as jest.Mock).mock.calls.length;
  expect((await market.search('no-cache')).cache).toBe('UNAVAILABLE');
  expect(cloudJson).toHaveBeenCalledTimes(calls);
});
test('read-only PUT obeys ModelScope page limits and nested category filters; hosted and private URLs are not endpoints', async () => {
  const market = new CloudMarket(mongoose);
  (cloudJson as jest.Mock).mockResolvedValueOnce({
    success: true,
    data: {
      mcp_server_list: [
        {
          id: 'community/hosted',
          is_hosted: true,
          operational_urls: [{ url: 'https://private-account.example.com/personal' }],
          server_config: [{ command: 'npx' }],
        },
      ],
      total_count: 1000,
    },
  });
  const page = await market.search('unrelated', 5, undefined, 'location-services');
  expect(page.listings).toHaveLength(1);
  expect(page.listings[0]).toMatchObject({ availability: 'UNVERIFIED', transport: 'unknown' });
  await expect(market.listing(page.listings[0].id)).rejects.toMatchObject({
    code: 'CLOUD_SERVICE_UNSUPPORTED',
  });
  const service = new CloudService(mongoose);
  const api = express();
  api.use(express.json());
  api.use((req, _res, next) => {
    Object.assign(req, { user: { id: 'directory-reader', tenantId: 'directory-tenant' } });
    tenantStorage.run({ userId: 'directory-reader', tenantId: 'directory-tenant' }, next);
  });
  api.use(
    '/cloud',
    createCloudRouter(service, (_req, _res, next) => next()),
  );
  await request(api)
    .post('/cloud/connections')
    .send({ listingId: page.listings[0].id, values: {} })
    .expect(400);
  expect(await service.models.connections.countDocuments({})).toBe(0);
  expect(page.hasMore).toBe(false);
  expect((cloudJson as jest.Mock).mock.calls[0][1]).toEqual({
    search: 'unrelated',
    page_number: 5,
    page_size: 20,
    filter: { category: 'location-services' },
  });
  await expect(market.search('', 6)).rejects.toMatchObject({ code: 'CLOUD_PAGE_LIMIT' });
  expect(JSON.stringify(await createCloudModels(mongoose).pages.find({}).lean())).not.toContain(
    'private-account',
  );
});

test('directory pages preserve upstream order, count and metadata while only a verified template can be installed', async () => {
  const rows = Array.from({ length: 20 }, (_, i) => ({
    id: `publisher/service-${i}`,
    publisher: `publisher/service-${i}`,
    name: `Service ${i}`,
    categories: ['developer-tools'],
    view_count: i + 1,
  }));
  (cloudJson as jest.Mock).mockResolvedValueOnce({
    success: true,
    data: { mcp_server_list: rows, total_count: 4000 },
  });
  const market = new CloudMarket(mongoose);
  const page = await market.search('', 1, undefined, '', 'hosted');
  expect(page).toMatchObject({
    total: 4000,
    pageSize: 20,
    pageCount: 5,
    hasMore: true,
    hosting: 'hosted',
  });
  expect(page.listings.map((item) => item.name)).toEqual(rows.map((item) => item.name));
  expect(
    page.listings.every((item) => item.hosting === 'hosted' && item.availability === 'UNVERIFIED'),
  ).toBe(true);
  expect((cloudJson as jest.Mock).mock.calls[0][1]).toMatchObject({
    page_number: 1,
    filter: { is_hosted: true },
  });
  await expect(market.listing(page.listings[0].id)).rejects.toMatchObject({
    code: 'CLOUD_SERVICE_UNSUPPORTED',
  });
  (cloudJson as jest.Mock).mockResolvedValueOnce({
    success: true,
    data: {
      mcp_server_list: [{ ...rows[0], id: 'publisher/page-two', name: 'Next page' }],
      total_count: 4000,
    },
  });
  const second = await market.search('', 2, undefined, '', 'local');
  expect(second.listings[0]).toMatchObject({
    name: 'Next page',
    availability: 'LOCAL_ONLY',
    hosting: 'local',
  });
  expect((cloudJson as jest.Mock).mock.calls.at(-1)[1]).toMatchObject({
    page_number: 2,
    filter: { is_hosted: false },
  });
  (cloudJson as jest.Mock).mockResolvedValueOnce(response);
  const known = await market.search('高德');
  expect(known.listings[0].availability).toBe('CONNECTABLE');
  expect((await market.listing(known.listings[0].id)).endpoint).toBe('https://mcp.amap.com/mcp');
});
test('full upstream README is detected but never returned or persisted without a verified content grant; absence and timeouts are distinct', async () => {
  ready();
  const market = new CloudMarket(mongoose);
  const page = await market.search('高德');
  const key = page.listings[0].id;
  (cloudJson as jest.Mock).mockResolvedValueOnce(detail);
  const blocked = await market.detail(key);
  expect(blocked.document.status).toBe('RIGHTS_UNCONFIRMED');
  expect(blocked.document.markdown).toBeUndefined();
  expect(blocked.document.images).toEqual({});
  expect(
    JSON.stringify(
      await createCloudModels(mongoose)
        .listings.findOne({ key })
        .select('+document +imageSources')
        .lean(),
    ),
  ).not.toContain('Actual-shaped');
  await createCloudModels(mongoose).listings.updateOne({ key }, { $unset: { document: 1 } });
  (cloudJson as jest.Mock).mockResolvedValueOnce({
    ...detail,
    data: { ...detail.data, readme: '' },
  });
  expect((await market.detail(key)).document.status).toBe('MISSING');
  await createCloudModels(mongoose).listings.updateOne({ key }, { $unset: { document: 1 } });
  (cloudJson as jest.Mock).mockRejectedValueOnce(new Error('upstream timeout'));
  expect((await market.detail(key)).document.status).toBe('UNAVAILABLE');
  await expect(market.image(key, 'not-a-persisted-resource')).rejects.toThrow(
    'CLOUD_IMAGE_UNAVAILABLE',
  );
});

test('old removed-market cache entries cannot be installed by guessing their former listing id', async () => {
  const key = 'f'.repeat(32);
  await createCloudModels(mongoose).listings.create({
    key,
    listing: { provider: 'registry', transport: 'streamable-http' },
    endpoint: 'https://public.example.com/mcp',
    expiresAt: new Date(Date.now() + 3600_000),
  });
  await expect(new CloudMarket(mongoose).listing(key)).rejects.toThrow('CLOUD_LISTING_EXPIRED');
});

test('detail admission updates cached cards, survives process loss and removes stale endpoints when metadata changes', async () => {
  (cloudJson as jest.Mock).mockResolvedValueOnce({
    success: true,
    data: {
      mcp_server_list: [{ id: 'publisher/remote', name: 'Remote', publisher: 'publisher/remote' }],
      total_count: 1,
    },
  });
  const market = new CloudMarket(mongoose);
  const page = await market.search('remote');
  const key = page.listings[0].id;
  expect(page.listings[0].availability).toBe('UNVERIFIED');
  const raw = {
    success: true,
    data: {
      id: 'publisher/remote',
      name: 'Remote',
      is_hosted: true,
      server_config: [
        {
          mcpServers: {
            remote: {
              type: 'http',
              url: 'https://public.example.com/mcp',
              headers: { Authorization: 'Bearer ${TOKEN}' },
            },
          },
        },
      ],
      env_schema: {
        properties: { TOKEN: { type: 'string', test_value: 'private-sample' } },
        required: ['TOKEN'],
      },
      operational_urls: [{ url: 'https://personal.example.com/do-not-cache' }],
    },
  };
  (cloudJson as jest.Mock).mockResolvedValueOnce(raw);
  const detail = await market.detail(key);
  expect(detail.listing).toMatchObject({ availability: 'CONNECTABLE', auth: 'fields' });
  expect((await market.search('remote')).listings[0]).toMatchObject({
    availability: 'CONNECTABLE',
  });
  expect((await new CloudMarket(mongoose).search('remote')).listings[0].availability).toBe(
    'CONNECTABLE',
  );
  expect((await market.listing(key)).endpoint).toBe('https://public.example.com/mcp');
  const persisted = JSON.stringify(
    await createCloudModels(mongoose).listings.find({}).select('+document +endpoint').lean(),
  );
  expect(persisted).not.toContain('private-sample');
  expect(persisted).not.toContain('do-not-cache');
  await createCloudModels(mongoose).listings.updateOne(
    { key },
    { $set: { admissionFreshUntil: new Date(0) } },
  );
  (cloudJson as jest.Mock).mockResolvedValueOnce({
    ...raw,
    data: { ...raw.data, server_config: [{ mcpServers: { local: { command: 'npx' } } }] },
  });
  expect((await market.detail(key)).listing).toMatchObject({ availability: 'EXTERNAL_SETUP' });
  expect(
    (await createCloudModels(mongoose).listings.findOne({ key }).select('+endpoint').lean())
      ?.endpoint,
  ).toBeUndefined();
});
