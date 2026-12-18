import https from 'node:https';
import { lookup } from 'node:dns/promises';
import { HttpsProxyAgent } from 'https-proxy-agent';
import { isPrivateIP } from '~/auth/ip';
import { PluginError } from './errors';

const API_HOST = 'api.skillhub.cn';
const DOWNLOAD_HOSTS = new Set(['skillhub-1388575217.cos.accelerate.myqcloud.com']);
export function validateSkillHubTarget(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new PluginError('MARKET_TARGET_BLOCKED');
  }
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.hash ||
    (url.port && url.port !== '443') ||
    (url.hostname !== API_HOST && !DOWNLOAD_HOSTS.has(url.hostname))
  )
    throw new PluginError('MARKET_TARGET_BLOCKED');
  return url;
}
export type PluginTransport = (
  url: string,
  signal?: AbortSignal,
  limit?: number,
) => Promise<Buffer>;

/** Pin every redirect's public address, including proxy CONNECT, to prevent DNS rebinding. */
export const skillHubGet: PluginTransport = async (raw, signal, limit = 3 * 1024 * 1024) => {
  const cancellation = AbortSignal.any([AbortSignal.timeout(25_000), ...(signal ? [signal] : [])]);
  let target = raw;
  for (let hop = 0; hop < 5; hop++) {
    cancellation.throwIfAborted();
    const url = validateSkillHubTarget(target);
    const addresses = await new Promise<Array<{ address: string; family: number }>>(
      (resolve, reject) => {
        const abort = () => reject(new PluginError('MARKET_CANCELLED_OR_TIMEOUT', 503));
        cancellation.addEventListener('abort', abort, { once: true });
        lookup(url.hostname, { all: true })
          .then(resolve, () => reject(new PluginError('MARKET_UNAVAILABLE', 503)))
          .finally(() => cancellation.removeEventListener('abort', abort));
      },
    );
    cancellation.throwIfAborted();
    if (!addresses.length || addresses.some(({ address }) => isPrivateIP(address)))
      throw new PluginError('MARKET_TARGET_BLOCKED');
    const configuredProxy =
      process.env.HTTPS_PROXY ??
      process.env.https_proxy ??
      process.env.HTTP_PROXY ??
      process.env.http_proxy ??
      process.env.ALL_PROXY ??
      process.env.all_proxy;
    const bypass = (process.env.NO_PROXY ?? process.env.no_proxy ?? '').split(',').some((entry) => {
      const host = entry.trim().toLowerCase().replace(/:443$/, '');
      return (
        host === '*' ||
        host === url.hostname ||
        (host.startsWith('.') && url.hostname.endsWith(host))
      );
    });
    const proxy = bypass ? undefined : configuredProxy;
    if (proxy && !/^https?:\/\//i.test(proxy))
      throw new PluginError('MARKET_PROXY_UNSUPPORTED', 503);
    const agent = proxy ? new HttpsProxyAgent(proxy) : new https.Agent();
    const response = await new Promise<{ location?: string; buffer: Buffer }>((resolve, reject) => {
      const headers: Record<string, string> = {
        Host: url.hostname,
        Accept: 'application/json, application/zip',
      };
      if (url.hostname === API_HOST && process.env.SKILLHUB_API_KEY)
        headers['X-API-Key'] = process.env.SKILLHUB_API_KEY;
      const request = https.get(
        {
          hostname: addresses[0].address,
          port: 443,
          servername: url.hostname,
          path: url.pathname + url.search,
          headers,
          agent,
          signal: cancellation,
        },
        (res) => {
          const status = res.statusCode ?? 503;
          if ([301, 302, 303, 307, 308].includes(status)) {
            res.resume();
            if (!res.headers.location)
              return reject(new PluginError('MARKET_REDIRECT_INVALID', 502));
            try {
              return resolve({
                location: new URL(res.headers.location, url).href,
                buffer: Buffer.alloc(0),
              });
            } catch {
              return reject(new PluginError('MARKET_REDIRECT_INVALID', 502));
            }
          }
          if (status !== 200) {
            res.resume();
            const code =
              new Map([
                [429, 'MARKET_RATE_LIMITED'],
                [401, 'MARKET_KEY_REQUIRED'],
                [403, 'MARKET_KEY_REQUIRED'],
                [404, 'MARKET_NOT_FOUND'],
              ]).get(status) ?? 'MARKET_UNAVAILABLE';
            return reject(
              new PluginError(code, status === 404 ? 404 : 503, status === 429 ? 30 : undefined),
            );
          }
          if (Number(res.headers['content-length']) > limit) {
            res.destroy();
            return reject(new PluginError('PACKAGE_TOO_LARGE'));
          }
          const chunks: Buffer[] = [];
          let bytes = 0;
          res.on('data', (chunk: Buffer) => {
            bytes += chunk.length;
            if (bytes > limit) {
              res.destroy();
              reject(new PluginError('PACKAGE_TOO_LARGE'));
              return;
            }
            chunks.push(chunk);
          });
          res.on('error', reject);
          res.on('end', () => resolve({ buffer: Buffer.concat(chunks) }));
        },
      );
      request.on('error', () =>
        reject(
          new PluginError(
            cancellation.aborted ? 'MARKET_CANCELLED_OR_TIMEOUT' : 'MARKET_UNAVAILABLE',
            503,
          ),
        ),
      );
    }).finally(() => agent.destroy());
    if (!response.location) return response.buffer;
    target = response.location;
  }
  throw new PluginError('MARKET_REDIRECT_LIMIT', 502);
};
