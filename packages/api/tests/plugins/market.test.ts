import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import https from 'node:https';
import dns from 'node:dns/promises';
import { SkillHubMarket, normalizeMarketList } from '../../src/plugins/market';
import { skillHubGet, validateSkillHubTarget } from '../../src/plugins/http';
import { fixturePackage } from './fixture';

afterEach(() => jest.restoreAllMocks());
test('long display metadata no longer rejects a whole market page; upstream icons survive normalization', () => {
  const result = normalizeMarketList(
    {
      code: 0,
      data: {
        total: 2,
        skills: [
          {
            slug: 'long-description',
            name: 'Long description',
            version: '1.0.0',
            description: '字'.repeat(3267),
            iconUrl: 'https://cloudcache.tencent-cloud.com/fixture.png',
          },
          {
            slug: 'unsafe-icon',
            name: 'Unsafe icon',
            version: '1.0.0',
            iconUrl: 'https://127.0.0.1/private.png',
          },
        ],
      },
    },
    1,
    20,
  );
  expect(result.items).toHaveLength(2);
  expect(result.items[0].description).toHaveLength(2000);
  expect(result.items[0].iconUrl).toBe('https://cloudcache.tencent-cloud.com/fixture.png');
  expect(result.items[1].iconUrl).toBeUndefined();
});
test('invalid upstream responses are never cached; successful retry is cached', async () => {
  const transport = jest
    .fn()
    .mockResolvedValueOnce(
      Buffer.from(JSON.stringify({ code: 0, data: { total: 1, skills: [{ slug: 'broken' }] } })),
    )
    .mockResolvedValue(
      Buffer.from(
        JSON.stringify({
          code: 0,
          data: { total: 1, skills: [{ slug: 'recovered', version: '1.0.0' }] },
        }),
      ),
    );
  const market = new SkillHubMarket(transport);
  await expect(market.search({})).rejects.toMatchObject({ code: 'MARKET_RESPONSE_INVALID' });
  expect((await market.search({})).items[0].externalId).toBe('recovered');
  expect((await market.search({})).items[0].externalId).toBe('recovered');
  expect(transport).toHaveBeenCalledTimes(2);
});
test('detail icon falls back to the public owner image without exposing unsafe URLs', async () => {
  const fixture = await fixturePackage();
  const market = new SkillHubMarket(async (...args) => {
    const bytes = await fixture.transport(...args);
    if (new URL(args[0]).pathname.endsWith('/fixture-plugin')) {
      const value = JSON.parse(bytes.toString());
      value.skill.iconUrl = 'javascript:alert(1)';
      value.owner.image = 'https://avatars.githubusercontent.com/u/123';
      return Buffer.from(JSON.stringify(value));
    }
    return bytes;
  });
  expect((await market.detail('fixture-plugin')).item.iconUrl).toBe(
    'https://avatars.githubusercontent.com/u/123',
  );
});
test('normalizes documented envelope and bare v1 formats independently', async () => {
  const page = normalizeMarketList(
    {
      code: 0,
      data: {
        total: 1,
        skills: [{ slug: 'fixture-plugin', name: 'Fixture', version: '1.0.0', source: 'official' }],
      },
    },
    1,
    20,
  );
  expect(page.items[0]).toMatchObject({
    source: 'skillhub',
    distributionSource: 'official',
    externalId: 'fixture-plugin',
  });
  const fixture = await fixturePackage();
  const market = new SkillHubMarket(fixture.transport);
  expect((await market.detail('fixture-plugin')).versions[0].version).toBe('1.0.0');
  expect((await market.preview('fixture-plugin', '1.0.0')).body).toContain(
    'Fixture domain instructions',
  );
  await expect(market.manifest('fixture-plugin', '2.0.0')).rejects.toMatchObject({
    code: 'VERSION_MISMATCH',
  });
});

test('public download/star metrics retain real zero; malformed or missing counters remain unknown', () => {
  const page = normalizeMarketList(
    {
      code: 0,
      data: {
        total: 3,
        skills: [
          {
            slug: 'popular',
            version: '1.0.0',
            downloads: 4213456,
            stars: 354,
            updated_at: 1792380000000,
          },
          { slug: 'new', version: '1.0.0', downloads: 0, stars: 0 },
          { slug: 'unknown', version: '1.0.0', downloads: -1, stars: 'unknown', updated_at: 9e15 },
        ],
      },
    },
    1,
    20,
  );
  expect(page.items[0]).toMatchObject({
    downloads: 4213456,
    stars: 354,
    updatedAt: '2026-10-19T03:20:00.000Z',
  });
  expect(page.items[1]).toMatchObject({ downloads: 0, stars: 0 });
  expect(page.items[2].downloads).toBeUndefined();
  expect(page.items[2].stars).toBeUndefined();
  expect(page.items[2].updatedAt).toBeUndefined();
});

test('v1 detail uses documented nested stats and maps the market timestamp', async () => {
  const fixture = await fixturePackage();
  const market = new SkillHubMarket(async (...args) => {
    const response = JSON.parse((await fixture.transport(...args)).toString());
    if (response.skill) {
      response.skill.stats = { downloads: 12345, stars: 0 };
      response.skill.updatedAt = 1792380000000;
    }
    return Buffer.from(JSON.stringify(response));
  });
  expect((await market.detail('fixture-plugin')).item).toMatchObject({
    downloads: 12345,
    stars: 0,
    updatedAt: '2026-10-19T03:20:00.000Z',
  });
});

test.each(['updated_at', 'downloads', 'stars', 'score'] as const)(
  'forwards the documented %s ordering to the upstream, with a distinct cache key',
  async (sortBy) => {
    const transport = jest
      .fn()
      .mockResolvedValue(Buffer.from(JSON.stringify({ code: 0, data: { total: 0, skills: [] } })));
    const market = new SkillHubMarket(transport);
    await market.search({ keyword: 'report', category: 'data-analysis', sortBy });
    const target = new URL(transport.mock.calls[0][0]);
    expect(target.searchParams.get('sortBy')).toBe(sortBy);
    expect(target.searchParams.get('order')).toBe('desc');
    expect(target.searchParams.get('keyword')).toBe('report');
    expect(target.searchParams.get('category')).toBe('data-analysis');
    await market.search({
      keyword: 'report',
      category: 'data-analysis',
      sortBy: sortBy === 'stars' ? 'downloads' : 'stars',
    });
    await market.search({ keyword: 'report', category: 'data-analysis', sortBy });
    expect(transport).toHaveBeenCalledTimes(2);
  },
);

test('market cache expires after 30 seconds and new public entries appear without importing or installing them', async () => {
  let now = 1792380000000;
  jest.spyOn(Date, 'now').mockImplementation(() => now);
  const response = (slug: string) =>
    Buffer.from(
      JSON.stringify({
        code: 0,
        data: { total: 1, skills: [{ slug, version: '1.0.0' }] },
      }),
    );
  const transport = jest
    .fn()
    .mockResolvedValueOnce(response('old-entry'))
    .mockResolvedValueOnce(response('new-public-entry'));
  const market = new SkillHubMarket(transport);
  const first = await market.search({});
  now += 29000;
  const cached = await market.search({});
  expect(cached.fetchedAt).toBe(first.fetchedAt);
  expect(transport).toHaveBeenCalledTimes(1);
  now += 1001;
  const fresh = await market.search({});
  expect(fresh.items[0].externalId).toBe('new-public-entry');
  expect(fresh.fetchedAt).toBe(new Date(now).toISOString());
  expect(transport).toHaveBeenCalledTimes(2);
  await expect(market.search({ sortBy: 'bad' as never })).rejects.toThrow();
  expect(transport).toHaveBeenCalledTimes(2);
});
test.each([
  'http://api.skillhub.cn',
  'https://127.0.0.1/a',
  'https://api.skillhub.cn.evil.example/a',
  'https://api.skillhub.cn:444/a',
  'https://user:password@api.skillhub.cn/a',
])('blocks arbitrary or credentialed target %s', (url) => {
  expect(() => validateSkillHubTarget(url)).toThrow('MARKET_TARGET_BLOCKED');
});
test.each([
  ['https://169.254.169.254/metadata', 'MARKET_TARGET_BLOCKED'],
  ['http://[invalid', 'MARKET_REDIRECT_INVALID'],
])('redirect dispatch rejects unsafe or malformed next hops: %s', async (location, code) => {
  jest.spyOn(dns, 'lookup').mockResolvedValue([{ address: '1.1.1.1', family: 4 }] as never);
  const get = jest.spyOn(https, 'get').mockImplementation((_options, callback) => {
    const res = Readable.from([]) as import('node:http').IncomingMessage;
    res.statusCode = 302;
    res.headers = { location };
    const request = new EventEmitter();
    queueMicrotask(() => callback!(res));
    return request as import('node:http').ClientRequest;
  });
  await expect(
    skillHubGet('https://api.skillhub.cn/api/v1/download?slug=fixture&version=1.0.0'),
  ).rejects.toMatchObject({ code });
  expect(get).toHaveBeenCalledTimes(1);
});
test('fails closed when an allowed hostname resolves to private space', async () => {
  jest.spyOn(dns, 'lookup').mockResolvedValue([{ address: '10.0.0.5', family: 4 }] as never);
  const get = jest.spyOn(https, 'get');
  await expect(skillHubGet('https://api.skillhub.cn/api/v1/categories')).rejects.toMatchObject({
    code: 'MARKET_TARGET_BLOCKED',
  });
  expect(get).not.toHaveBeenCalled();
});
