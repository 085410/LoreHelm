export class CloudError extends Error {
  constructor(
    readonly code: string,
    readonly statusCode = 400,
  ) {
    super(code);
    this.name = 'CloudError';
  }
}
export function cloudError(error: unknown): CloudError {
  return error instanceof CloudError ? error : new CloudError('CLOUD_REMOTE_UNAVAILABLE', 503);
}
