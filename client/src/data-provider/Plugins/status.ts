interface PluginRequestFailure {
  code?: string;
  response?: { status?: number; data?: { error?: string } };
}
export function pluginRequestCode(error: unknown): string {
  const failure = error as PluginRequestFailure | null;
  if (failure?.response?.data?.error) return failure.response.data.error;
  if (failure?.code === 'ERR_NETWORK') return 'PLUGIN_REQUEST_NETWORK';
  if (failure?.code === 'ECONNABORTED' || failure?.code === 'ETIMEDOUT')
    return 'PLUGIN_REQUEST_TIMEOUT';
  if (failure?.response?.status && failure.response.status >= 500) return 'MARKET_UNAVAILABLE';
  return 'PLUGIN_OPERATION_FAILED';
}
export function retryPluginQuery(failureCount: number, error: unknown): boolean {
  return (
    failureCount < 1 &&
    [
      'MARKET_UNAVAILABLE',
      'MARKET_CANCELLED_OR_TIMEOUT',
      'PLUGIN_REQUEST_NETWORK',
      'PLUGIN_REQUEST_TIMEOUT',
    ].includes(pluginRequestCode(error))
  );
}
