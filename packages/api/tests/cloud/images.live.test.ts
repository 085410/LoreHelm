import { performance } from 'node:perf_hooks';
import { z } from 'zod';
import { CloudImages } from '../../src/cloud/images';
import { cloudError } from '../../src/cloud/errors';
import { allowedDocumentImage } from '../../src/cloud/document';
import * as http from '../../src/cloud/http';

const live = process.env.CLOUD_IMAGE_UAT === '1' ? test : test.skip;
live(
  'real ModelScope catalog icons use bounded cold downloads and then memory-cache hits',
  async () => {
    const raw = z
      .object({
        success: z.literal(true),
        data: z.object({
          mcp_server_list: z.array(z.object({ logo_url: z.string().optional() })).max(20),
        }),
      })
      .parse(
        await http.cloudJson('https://modelscope.cn/openapi/v1/mcp/servers', {
          search: '',
          page_number: 1,
          page_size: 20,
          filter: { is_hosted: true },
        }),
      );
    const urls = raw.data.mcp_server_list.flatMap((row) => {
      const url = allowedDocumentImage(row.logo_url ?? '', 'https://modelscope.cn/');
      return url ? [url] : [];
    });
    expect(urls.length).toBeGreaterThan(2);
    const images = new CloudImages();
    const requests = jest.spyOn(http, 'cloudFetch');
    try {
      const start = performance.now();
      const cold = await Promise.allSettled(urls.map((url) => images.get(url, true)));
      const coldMs = performance.now() - start;
      const downloads = requests.mock.calls.length;
      const warmStart = performance.now();
      const warm = await Promise.allSettled(urls.map((url) => images.get(url, true)));
      const warmMs = performance.now() - warmStart;
      expect(requests).toHaveBeenCalledTimes(downloads);
      expect(cold.filter((result) => result.status === 'fulfilled').length).toBeGreaterThan(2);
      expect(warm.map((result) => result.status)).toEqual(cold.map((result) => result.status));
      console.info('MODELSCOPE_IMAGE_UAT', {
        network: process.env.NO_PROXY === '*' ? 'direct' : 'inherited proxy',
        icons: urls.length,
        success: cold.filter((result) => result.status === 'fulfilled').length,
        downloaded: downloads,
        coldMs: Math.round(coldMs),
        warmMs: Math.round(warmMs * 100) / 100,
        additionalWarmDownloads: requests.mock.calls.length - downloads,
        failures: cold.flatMap((result) =>
          result.status === 'rejected' ? [cloudError(result.reason).code] : [],
        ),
        pngBytes: cold.reduce(
          (total, result) => total + (result.status === 'fulfilled' ? result.value.length : 0),
          0,
        ),
      });
    } finally {
      requests.mockRestore();
    }
  },
  90_000,
);
