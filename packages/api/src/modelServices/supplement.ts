import axios from 'axios';
import dns from 'node:dns';
import { HttpsProxyAgent } from 'https-proxy-agent';
import { z } from 'zod';
import type { TModelMetadata, TModelMetadataMap } from '@lorehelm/data-provider';
import type { ModelServiceRuntimeConfig } from '@lorehelm/data-schemas';
import { createSSRFSafeAgents } from '~/auth';
import { isPrivateIP } from '~/auth/ip';
import { getProxyUrlForUrl } from '~/utils/proxy';
import { modelCatalogMetadata } from './metadata';
import cherryin from './catalog/cherryin.json';

const reference = 'https://open.cherryin.net/api/pricing';
const documented = modelCatalogMetadata(cherryin, `${cherryin.checkedAt}T00:00:00.000Z`);
const responseSchema = z.object({ data: z.array(z.unknown()).max(20000) });
export type CatalogSupplementFetcher = (url: string) => Promise<unknown>;

function catalogProxyAgent(
  proxy: string,
  target: URL,
  signal: AbortSignal,
): HttpsProxyAgent<string> {
  const agent = new HttpsProxyAgent(proxy);
  const connect = agent.connect.bind(agent);
  agent.connect = async (request, options) => {
    signal.throwIfAborted();
    if (
      options.secureEndpoint !== true ||
      options.host !== target.hostname ||
      Number(options.port) !== 443
    )
      throw new Error('Public model catalog target changed.');
    const addresses = await dns.promises.lookup(target.hostname, { all: true });
    signal.throwIfAborted();
    if (!addresses.length || addresses.some(({ address }) => isPrivateIP(address)))
      throw Object.assign(new Error('Public model catalog resolved to a restricted address.'), {
        code: 'ESSRF',
      });
    return connect(request, {
      ...options,
      host: addresses[0].address,
      servername: target.hostname,
    });
  };
  return agent;
}

async function fetchPublicCatalog(url: string): Promise<unknown> {
  const target = new URL(url);
  const proxy = getProxyUrlForUrl(target);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  const agents = createSSRFSafeAgents();
  let proxyAgent: HttpsProxyAgent<string> | undefined;
  try {
    proxyAgent = proxy ? catalogProxyAgent(proxy, target, controller.signal) : undefined;
    const response = await axios.get(url, {
      timeout: 5000,
      signal: controller.signal,
      maxRedirects: 0,
      maxContentLength: 8 * 1024 * 1024,
      maxBodyLength: 8 * 1024 * 1024,
      proxy: false,
      httpAgent: agents.httpAgent,
      httpsAgent: proxyAgent ?? agents.httpsAgent,
      headers: {
        Accept: 'application/json',
        Authorization: undefined,
        'x-api-key': undefined,
        Cookie: undefined,
      },
    });
    return response.data;
  } finally {
    clearTimeout(timer);
    agents.httpAgent.destroy();
    agents.httpsAgent.destroy();
    proxyAgent?.destroy();
  }
}

function hasCherryPublicCatalog(baseURL: string): boolean {
  try {
    const url = new URL(baseURL);
    return (
      url.protocol === 'https:' &&
      url.hostname === 'open.cherryin.net' &&
      !url.port &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      ['', '/v1'].includes(url.pathname.replace(/\/+$/, ''))
    );
  } catch {
    return false;
  }
}

function publicDeclaration(entry: TModelMetadata, source: 'API' | 'PROFILE'): TModelMetadata {
  return {
    capacities: {},
    capabilities: Object.fromEntries(
      Object.entries(entry.capabilities).map(([key, value]) => [
        key,
        { ...value, source, reference },
      ]),
    ),
    ...(entry.protocols ? { protocols: { ...entry.protocols, source, reference } } : {}),
    checkedAt: entry.checkedAt,
  };
}

export function documentedCatalogSupplement(
  service: Pick<ModelServiceRuntimeConfig, 'baseURL'>,
  model: string,
): TModelMetadata | undefined {
  if (!hasCherryPublicCatalog(service.baseURL) || !Object.hasOwn(documented, model)) return;
  return publicDeclaration(documented[model], 'PROFILE');
}

/** Public supplements can enrich only the authenticated catalog; they never add available IDs. */
export async function enrichModelCatalog(
  service: Pick<ModelServiceRuntimeConfig, 'baseURL'>,
  metadata: TModelMetadataMap,
  fetcher: CatalogSupplementFetcher = fetchPublicCatalog,
): Promise<TModelMetadataMap> {
  if (!hasCherryPublicCatalog(service.baseURL) || Object.keys(metadata).length === 0)
    return metadata;
  try {
    const response = responseSchema.safeParse(await fetcher(reference));
    if (!response.success) return metadata;
    const supplement = modelCatalogMetadata(response.data);
    return Object.fromEntries(
      Object.entries(metadata).map(([model, entry]) => {
        const addition = Object.hasOwn(supplement, model) ? supplement[model] : undefined;
        if (!addition) return [model, entry];
        const additionMetadata = publicDeclaration(addition, 'API');
        return [
          model,
          {
            ...entry,
            capabilities: { ...additionMetadata.capabilities, ...entry.capabilities },
            protocols: entry.protocols ?? additionMetadata.protocols,
          },
        ];
      }),
    );
  } catch {
    return metadata;
  }
}
