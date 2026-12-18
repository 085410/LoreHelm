import type { TModelServiceProviderId } from '@lorehelm/data-provider';

export type ModelServiceProviderMeta = {
  providerId: TModelServiceProviderId;
  displayName: string;
  logo: string;
  /** Explicit provider and endpoint identities, never model IDs. */
  aliases: readonly string[];
};

const CUSTOM_MODEL_SERVICE_ID_PATTERN = /^custom_[a-f0-9]{24}$/;

export function isCustomModelServiceProviderId(value: string): boolean {
  return CUSTOM_MODEL_SERVICE_ID_PATTERN.test(value);
}

const providerMetadata: readonly ModelServiceProviderMeta[] = [
  {
    providerId: 'alibaba-bailian',
    displayName: '阿里云百炼',
    logo: '/assets/qwen.svg',
    aliases: ['alibaba-bailian', 'alibaba bailian', '阿里云百炼', 'bailian', 'qwen'],
  },
  {
    providerId: 'zhipu-ai',
    displayName: '智谱 AI',
    logo: '/assets/zhipu.svg',
    aliases: ['zhipu-ai', 'zhipu ai', '智谱 ai', 'zhipu', 'glm'],
  },
  {
    providerId: 'deepseek',
    displayName: 'DeepSeek',
    logo: '/assets/deepseek.svg',
    aliases: ['deepseek'],
  },
  {
    providerId: 'volcengine',
    displayName: '火山引擎',
    logo: '/assets/volcengine.svg',
    aliases: ['volcengine', '火山引擎', '火山方舟'],
  },
];

export function getModelServiceProviderMeta(
  providerIdentity?: string | null,
): ModelServiceProviderMeta | undefined {
  const normalized = providerIdentity?.trim().toLowerCase();
  if (!normalized) {
    return undefined;
  }

  return providerMetadata.find(
    (provider) => provider.providerId === normalized || provider.aliases.includes(normalized),
  );
}

/**
 * Model-list responses are external input. Only render conventional HTTPS/HTTP
 * image URLs without credentials or secret-looking query parameters.
 */
export function getSafeRemoteModelIconUrl(value?: string | null): string | undefined {
  if (!value) {
    return undefined;
  }

  try {
    const url = new URL(value);
    if (
      (url.protocol !== 'https:' && url.protocol !== 'http:') ||
      !url.hostname ||
      url.username ||
      url.password
    ) {
      return undefined;
    }

    for (const key of url.searchParams.keys()) {
      if (/(api[-_]?key|token|secret|authorization|auth)/i.test(key)) {
        return undefined;
      }
    }

    return url.toString();
  } catch {
    return undefined;
  }
}

const MAX_PROVIDER_ICON_CHARS = 120000;
const PROVIDER_ICON_DATA_URL = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=\s]+$/;

export function getSafeProviderIconUrl(value?: string | null): string | undefined {
  if (!value) {
    return undefined;
  }

  const icon = value.trim();
  if (icon.length <= MAX_PROVIDER_ICON_CHARS && PROVIDER_ICON_DATA_URL.test(icon)) {
    return icon.replace(/\s+/g, '');
  }

  return getSafeRemoteModelIconUrl(icon);
}
