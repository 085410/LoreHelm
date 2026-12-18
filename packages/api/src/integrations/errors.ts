export class IntegrationError extends Error {
  constructor(
    public code: string,
    public status: number,
    message: string,
    public current?: number,
    public limit?: number,
  ) {
    super(message);
  }
}
export function integrationFailure(error: unknown): IntegrationError {
  if (error instanceof IntegrationError) return error;
  const quota = error as { code?: string; current?: number; limit?: number; message?: string };
  if (quota?.code === 'CONVERSATION_HISTORY_LIMIT')
    return new IntegrationError(
      quota.code,
      409,
      quota.message || 'History quota reached',
      quota.current,
      quota.limit,
    );
  return new IntegrationError(
    'INTEGRATION_EXECUTION_FAILED',
    500,
    '本次调用未完成，请查看请求状态后重试。',
  );
}
