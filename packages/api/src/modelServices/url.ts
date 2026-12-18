import { ModelServiceError } from './errors';

function parseHttpUrl(value: string): URL {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw new ModelServiceError('INVALID_BASE_URL', 'API 地址无效');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new ModelServiceError('INVALID_BASE_URL', 'API 地址必须使用 HTTP 或 HTTPS');
  }
  return url;
}

function withPathname(url: URL, pathname: string): string {
  url.pathname = pathname;
  url.hash = '';
  return url.toString().replace(/\/$/, '');
}

export function normalizeBaseURL(value: string): string {
  const url = parseHttpUrl(value);
  const trimmedPath = url.pathname.replace(/\/+$/, '');
  return withPathname(url, trimmedPath === '' ? '/' : trimmedPath);
}

export function resolveOpenAICompatibleBaseURL(value: string): string {
  const url = parseHttpUrl(value);
  const trimmedPath = url.pathname.replace(/\/+$/, '');
  return withPathname(url, trimmedPath === '' ? '/v1' : trimmedPath);
}
