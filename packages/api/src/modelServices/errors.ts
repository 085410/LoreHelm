export type ModelServiceErrorCode =
  | 'INVALID_MODEL_SETTINGS'
  | 'MODEL_SERVICE_CHANGED'
  | 'INVALID_API_KEY'
  | 'PROVIDER_UNREACHABLE'
  | 'INVALID_BASE_URL'
  | 'MODEL_LIST_UNSUPPORTED'
  | 'MODEL_LIST_FETCH_FAILED'
  | 'PROVIDER_NOT_FOUND'
  | 'MODEL_NOT_FOUND'
  | 'INVALID_ICON'
  | 'FORBIDDEN';

export class ModelServiceError extends Error {
  code: ModelServiceErrorCode;
  statusCode: number;
  status: number;

  constructor(code: ModelServiceErrorCode, message: string, statusCode = 400) {
    super(message);
    this.name = 'ModelServiceError';
    this.code = code;
    this.statusCode = statusCode;
    this.status = statusCode;
  }
}

export function isModelServiceError(error: unknown): error is ModelServiceError {
  return error instanceof ModelServiceError;
}
