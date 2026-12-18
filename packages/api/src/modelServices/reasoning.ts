/** These Chat Completions endpoints document replay of observed reasoning_content on tool turns. */
export function modelServiceReasoningReplay(
  baseURL: string,
  setting: 'auto' | 'enabled' | 'disabled' = 'auto',
): boolean {
  if (setting === 'disabled') return false;
  if (setting === 'enabled') return true;
  let endpoint: URL;
  try {
    endpoint = new URL(baseURL);
  } catch {
    return false;
  }
  if (
    endpoint.protocol !== 'https:' ||
    endpoint.username ||
    endpoint.password ||
    endpoint.search ||
    endpoint.hash ||
    (endpoint.port && endpoint.port !== '443')
  )
    return false;
  const path = endpoint.pathname.replace(/\/+$/, '');
  if (
    [
      'api.xiaomimimo.com',
      'token-plan-cn.xiaomimimo.com',
      'token-plan-sgp.xiaomimimo.com',
      'token-plan-ams.xiaomimimo.com',
    ].includes(endpoint.hostname)
  )
    return path === '/v1';
  return (
    /^ark\.[a-z-]+\.volces\.com$/.test(endpoint.hostname) &&
    ['/api/v3', '/api/plan/v3'].includes(path)
  );
}
