export class PluginError extends Error {
  constructor(
    public readonly code: string,
    public readonly status = 400,
    public readonly retryAfter?: number,
  ) {
    super(code);
  }
}
export function pluginError(error: unknown): PluginError {
  return error instanceof PluginError ? error : new PluginError('PLUGIN_OPERATION_FAILED', 503);
}
