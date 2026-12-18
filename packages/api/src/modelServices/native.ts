import type { ModelServiceRuntimeConfig } from '@lorehelm/data-schemas';
import type {
  TNativeSearchProtocol,
  TModelRuntimeCapabilities,
  TModelRuntimeCapabilitiesMap,
} from '@lorehelm/data-provider';
import { modelServiceMetadata } from './profiles';
import { modelRequestProtocol } from './protocol';
import { modelServiceReasoningReplay } from './reasoning';
import { observeNativeSearch } from './nativeProgress';

type NativeService = Pick<
  ModelServiceRuntimeConfig,
  'providerId' | 'baseURL' | 'modelMetadata' | 'discoveredModels' | 'manualModels' | 'modelSettings'
>;

function searchProtocol(service: NativeService, model: string): TNativeSearchProtocol | undefined {
  const explicit = service.modelSettings?.[model]?.nativeSearchProtocol;
  if (explicit && explicit !== 'auto') return explicit;
  let url: URL;
  try {
    url = new URL(service.baseURL);
  } catch {
    return;
  }
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.port && url.port !== '443')
  )
    return;
  const path = url.pathname.replace(/\/+$/, '');
  if (url.hostname === 'open.bigmodel.cn' && path === '/api/paas/v4') return 'zhipu';
  if (
    (url.hostname === 'dashscope.aliyuncs.com' ||
      url.hostname === 'dashscope-intl.aliyuncs.com' ||
      /^[a-z0-9-]+\.[a-z0-9-]+\.maas\.aliyuncs\.com$/.test(url.hostname)) &&
    path === '/compatible-mode/v1'
  ) {
    return ['glm-5.2', 'kimi-k3'].includes(model) ? 'responses' : 'bailian';
  }
  if (/^ark\.[a-z-]+\.volces\.com$/.test(url.hostname) && path === '/api/v3') return 'ark';
  if (url.hostname === 'api.deepseek.com' && ['', '/v1'].includes(path)) return 'responses';
  if (url.hostname === 'api.openai.com' && path === '/v1') return 'responses';
  if (url.hostname === 'openrouter.ai' && path === '/api/v1') return 'openrouter';
}

export function modelServiceRuntimeCapabilities(
  service: NativeService,
): TModelRuntimeCapabilitiesMap {
  const metadata = modelServiceMetadata(service);
  return Object.fromEntries(
    Object.entries(metadata).map(([model, entry]) => {
      const settings = service.modelSettings?.[model];
      const requestProtocol = modelRequestProtocol(entry, settings);
      let nativeSearch =
        entry.capabilities.webSearch?.supported === true
          ? searchProtocol(service, model)
          : undefined;
      if (requestProtocol === 'anthropic' || requestProtocol === 'gemini') nativeSearch = undefined;
      if (nativeSearch && ['responses', 'ark'].includes(nativeSearch)) {
        const explicit = settings?.requestProtocol;
        const declared = entry.protocols;
        if (explicit && explicit !== 'auto' && explicit !== 'responses') nativeSearch = undefined;
        if (
          declared &&
          ['API', 'PROFILE'].includes(declared.source) &&
          !declared.supported.includes('responses')
        )
          nativeSearch = undefined;
      } else if (requestProtocol === 'responses') nativeSearch = undefined;
      return [
        model,
        {
          tools: entry.capabilities.tools?.supported,
          requestProtocol,
          ...(['API', 'PROFILE'].includes(entry.protocols?.source ?? '')
            ? { supportedProtocols: entry.protocols?.supported }
            : {}),
          reasoningReplay: modelServiceReasoningReplay(service.baseURL, settings?.reasoningReplay),
          ...(entry.capabilities.tools == null &&
          service.providerId.startsWith('custom_') &&
          requestProtocol !== 'gemini'
            ? {
                toolProtocol:
                  requestProtocol === 'anthropic'
                    ? ('anthropic' as const)
                    : ('openai-compatible' as const),
              }
            : {}),
          ...(nativeSearch ? { nativeSearch } : {}),
          defaultWebSearch: Boolean(
            nativeSearch && service.modelSettings?.[model]?.nativeWebSearch,
          ),
        },
      ];
    }),
  );
}

type ModelFetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
type NativeTool = { type?: string; [key: string]: unknown };
type NativeBody = {
  tools?: NativeTool[];
  enable_search?: boolean;
  plugins?: { id?: string; engine?: string }[];
  max_tool_calls?: number;
  caching?: object;
};

/** Changes only the already-authorized model request, behind the existing guarded transport. */
export function nativeSearchFetch(
  transport: ModelFetch,
  protocol: TNativeSearchProtocol,
  enabled: boolean,
  scope?: object,
): ModelFetch {
  return async (input, init) => {
    let address: string;
    if (typeof input === 'string') address = input;
    else if (input instanceof URL) address = input.href;
    else address = input.url;
    const url = new URL(address);
    if (
      !/\/(?:chat\/completions|responses)$/.test(url.pathname) ||
      init?.method?.toUpperCase() !== 'POST' ||
      typeof init.body !== 'string'
    ) {
      return transport(input, init);
    }
    const body = JSON.parse(init.body) as NativeBody;
    if (!body || typeof body !== 'object' || Array.isArray(body)) return transport(input, init);
    const tools = (body.tools ?? []).filter((tool) => tool.type !== 'web_search');
    if (protocol === 'bailian') body.enable_search = enabled;
    if (protocol === 'zhipu' && enabled)
      tools.push({
        type: 'web_search',
        web_search: { enable: true, search_engine: 'search_std', search_result: true },
      });
    if (protocol === 'responses' || protocol === 'ark') {
      if (enabled)
        tools.push(
          protocol === 'ark' ? { type: 'web_search', sources: ['doubao'] } : { type: 'web_search' },
        );
      if (enabled) body.max_tool_calls = 3;
      if (protocol === 'ark' && enabled) delete body.caching;
    }
    if (protocol === 'openrouter') {
      const plugins = (body.plugins ?? []).filter((plugin) => plugin.id !== 'web');
      if (enabled) plugins.push({ id: 'web', engine: 'native' });
      if (plugins.length) body.plugins = plugins;
      else delete body.plugins;
    }
    if (tools.length) body.tools = tools;
    else delete body.tools;
    const send = (): Promise<Response> => transport(input, { ...init, body: JSON.stringify(body) });
    return enabled && scope ? observeNativeSearch(scope, protocol, init.signal, send) : send();
  };
}

export function assertModelToolCompatibility(
  capabilities: TModelRuntimeCapabilities | undefined,
  hasFunctionTools: boolean,
): void {
  if (!hasFunctionTools || capabilities?.tools !== false) return;
  throw Object.assign(
    new Error('当前模型已明确声明不支持工具调用，请选择支持工具调用的模型后重试。'),
    { code: 'MODEL_TOOLS_UNSUPPORTED', statusCode: 400 },
  );
}
