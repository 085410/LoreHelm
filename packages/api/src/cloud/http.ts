import { AsyncLocalStorage } from 'node:async_hooks';
import { context } from '@opentelemetry/api';
import { privateOutboundEndpointContext } from '~/telemetry/privateOutbound';
import https from 'node:https';
import { lookup } from 'node:dns/promises';
import { HttpsProxyAgent } from 'https-proxy-agent';
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js';
import { isPrivateIP } from '~/auth/ip';
import { CloudError } from './errors';

export const cloudWireContext: AsyncLocalStorage<{ dispatched: () => void; signal?: AbortSignal }> =
  new AsyncLocalStorage();
export function publicCloudUrl(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new CloudError('CLOUD_TARGET_BLOCKED');
  }
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (
    url.protocol !== 'https:' ||
    (url.port && url.port !== '443') ||
    url.username ||
    url.password ||
    url.hash ||
    host === 'localhost' ||
    !host.includes('.') ||
    /\.(?:local|internal|localhost|lan|home|test|invalid)$/.test(host) ||
    isPrivateIP(host)
  )
    throw new CloudError('CLOUD_TARGET_BLOCKED');
  return url;
}
export async function assertPublicCloudHost(value: string): Promise<void> {
  const url = publicCloudUrl(value);
  let rejectTimeout: (() => void) | undefined;
  const timer = setTimeout(() => {
    rejectTimeout?.();
  }, 10_000);
  timer.unref();
  try {
    const addresses = await Promise.race([
      lookup(url.hostname, { all: true }),
      new Promise<never>((_resolve, reject) => {
        rejectTimeout = () => reject(new CloudError('CLOUD_DNS_UNAVAILABLE', 503));
      }),
    ]);
    if (!addresses.length || addresses.some(({ address }) => isPrivateIP(address)))
      throw new CloudError('CLOUD_TARGET_BLOCKED');
  } finally {
    clearTimeout(timer);
  }
}
function proxyFor(host: string): string | undefined {
  const bypass = (process.env.NO_PROXY ?? process.env.no_proxy ?? '').split(',').some((item) => {
    const name = item.trim().toLowerCase();
    return name === '*' || name === host || (name.startsWith('.') && host.endsWith(name));
  });
  if (bypass) return undefined;
  const value =
    process.env.HTTPS_PROXY ??
    process.env.https_proxy ??
    process.env.HTTP_PROXY ??
    process.env.http_proxy ??
    process.env.ALL_PROXY ??
    process.env.all_proxy;
  if (value && !/^https?:\/\//.test(value)) throw new CloudError('CLOUD_PROXY_UNSUPPORTED', 503);
  return value;
}

/** Resolve once, reject every private answer, then dial that exact address, including through CONNECT. */
export const cloudFetch: FetchLike = async (input, init) => {
  const wire = cloudWireContext.getStore();
  const source = input instanceof Request ? input : undefined;
  const url = publicCloudUrl(source?.url ?? String(input));
  const signal = AbortSignal.any([
    AbortSignal.timeout(wire ? 60_000 : 120_000),
    ...(wire?.signal ? [wire.signal] : []),
    ...(init?.signal ? [init.signal] : []),
    ...(source?.signal ? [source.signal] : []),
  ]);
  signal.throwIfAborted();
  let dnsAbort: (() => void) | undefined;
  const addresses = await Promise.race([
    lookup(url.hostname, { all: true }),
    new Promise<never>((_resolve, reject) => {
      dnsAbort = () => reject(new CloudError('CLOUD_DNS_UNAVAILABLE', 503));
      signal.addEventListener('abort', dnsAbort, { once: true });
    }),
  ]).finally(() => {
    if (dnsAbort) signal.removeEventListener('abort', dnsAbort);
  });
  signal.throwIfAborted();
  if (!addresses.length || addresses.some(({ address }) => isPrivateIP(address)))
    throw new CloudError('CLOUD_TARGET_BLOCKED');
  const headers = new Headers(source?.headers);
  new Headers(init?.headers).forEach((value, key) => headers.set(key, value));
  for (const name of ['host', 'cookie', 'proxy-authorization', 'connection']) headers.delete(name);
  const body = init?.body ?? (source && source.method !== 'GET' ? await source.text() : undefined);
  if (body != null && typeof body !== 'string' && !(body instanceof URLSearchParams))
    throw new CloudError('CLOUD_REQUEST_UNSUPPORTED');
  headers.set('Host', url.host);
  const proxy = proxyFor(url.hostname);
  const agent = proxy ? new HttpsProxyAgent(proxy) : new https.Agent();
  return context.with(
    context.active().setValue(privateOutboundEndpointContext, true),
    () =>
      new Promise<Response>((resolve, reject) => {
        const request = https.request(
          {
            hostname: addresses[0].address,
            family: addresses[0].family,
            port: 443,
            servername: url.hostname,
            path: url.pathname + url.search,
            method: init?.method ?? source?.method ?? 'GET',
            headers: Object.fromEntries(headers),
            agent,
            signal,
          },
          (response) => {
            const status = response.statusCode ?? 502;
            if (status >= 300 && status < 400) {
              response.resume();
              agent.destroy();
              reject(new CloudError('CLOUD_REDIRECT_BLOCKED'));
              return;
            }
            const outputHeaders = new Headers();
            for (const [key, value] of Object.entries(response.headers)) {
              if (value != null && !['set-cookie', 'connection', 'transfer-encoding'].includes(key))
                outputHeaders.set(key, Array.isArray(value) ? value.join(', ') : value);
            }
            if ([204, 205, 304].includes(status)) {
              response.resume();
              agent.destroy();
              resolve(new Response(null, { status, headers: outputHeaders }));
              return;
            }
            let bytes = 0;
            let closed = false;
            const iterator = response[Symbol.asyncIterator]();
            const finish = () => {
              response.destroy();
              agent.destroy();
            };
            const stream = new ReadableStream<Uint8Array>({
              async pull(controller) {
                if (closed) return;
                try {
                  const next = await iterator.next();
                  if (closed) return;
                  if (next.done) {
                    closed = true;
                    controller.close();
                    finish();
                    return;
                  }
                  const chunk = Buffer.from(next.value);
                  bytes += chunk.length;
                  if (bytes > 16 * 1024 * 1024) throw new CloudError('CLOUD_RESPONSE_TOO_LARGE');
                  controller.enqueue(chunk);
                } catch (error) {
                  if (closed) return;
                  closed = true;
                  controller.error(
                    error instanceof CloudError
                      ? error
                      : new CloudError(
                          signal.aborted ? 'CLOUD_CANCELLED' : 'CLOUD_REMOTE_UNAVAILABLE',
                          503,
                        ),
                  );
                  finish();
                }
              },
              async cancel() {
                closed = true;
                finish();
                try {
                  await iterator.return?.();
                } catch {
                  /* The aborted reader is already closed. */
                }
              },
            });
            resolve(new Response(stream, { status, headers: outputHeaders }));
          },
        );
        if (wire && typeof body === 'string') {
          try {
            const message: unknown = JSON.parse(body);
            if (
              message &&
              typeof message === 'object' &&
              'method' in message &&
              message.method === 'tools/call'
            )
              request.once('finish', wire.dispatched);
          } catch {
            /* Non-JSON OAuth bodies are not MCP dispatches. */
          }
        }
        request.on('error', () => {
          agent.destroy();
          reject(
            new CloudError(signal.aborted ? 'CLOUD_CANCELLED' : 'CLOUD_REMOTE_UNAVAILABLE', 503),
          );
        });
        request.end(body?.toString());
      }),
  );
};

export async function cloudJson(
  url: string,
  body?: object,
  signal?: AbortSignal,
): Promise<unknown> {
  const response = await cloudFetch(url, {
    method: body ? 'PUT' : 'GET',
    body: body ? JSON.stringify(body) : undefined,
    headers: {
      Accept: 'application/json',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    signal: AbortSignal.any([AbortSignal.timeout(20_000), ...(signal ? [signal] : [])]),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new CloudError(
      response.status === 429 ? 'CLOUD_MARKET_RATE_LIMITED' : 'CLOUD_MARKET_UNAVAILABLE',
      503,
    );
  }
  return response.json();
}
