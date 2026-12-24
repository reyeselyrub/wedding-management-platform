/**
 * Standardized API error model aligned with `src/services/api/httpClient.ts`
 * and `src/services/errors.ts`.
 *
 * Security guarantees:
 * - Never serializes stack traces, raw SQL/PostgREST error messages, credentials,
 *   or environment variables into HTTP responses.
 */

export type ApiErrorCode =
  | 'VALIDATION'
  | 'UNAUTHENTICATED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'METHOD_NOT_ALLOWED'
  | 'CONFLICT'
  | 'EXPIRED'
  | 'REVOKED'
  | 'PAYLOAD_TOO_LARGE'
  | 'UNSUPPORTED_MEDIA_TYPE'
  | 'DEADLINE_PASSED'
  | 'RATE_LIMITED'
  | 'NOT_CONFIGURED'
  | 'NOT_IMPLEMENTED'
  | 'DEPENDENCY_UNAVAILABLE'
  | 'INTERNAL_ERROR';

export interface ApiErrorBody {
  readonly code: ApiErrorCode;
  readonly message: string;
  readonly requestId: string;
  readonly fieldErrors?: Readonly<Record<string, string>>;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: ApiErrorCode;
  readonly fieldErrors?: Readonly<Record<string, string>>;

  constructor(
    status: number,
    code: ApiErrorCode,
    message: string,
    fieldErrors?: Readonly<Record<string, string>>,
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    if (fieldErrors && Object.keys(fieldErrors).length > 0) {
      this.fieldErrors = fieldErrors;
    }
  }
}

export function serializeApiError(error: ApiError, requestId: string): ApiErrorBody {
  return error.fieldErrors
    ? {
        code: error.code,
        message: error.message,
        requestId,
        fieldErrors: error.fieldErrors,
      }
    : {
        code: error.code,
        message: error.message,
        requestId,
      };
}

export const Errors = {
  validation: (message = 'Request validation failed.', fieldErrors?: Record<string, string>) =>
    new ApiError(400, 'VALIDATION', message, fieldErrors),
  unauthenticated: (message = 'Authentication is required to access this resource.') =>
    new ApiError(401, 'UNAUTHENTICATED', message),
  forbidden: (message = 'You do not have permission to perform this action.') =>
    new ApiError(403, 'FORBIDDEN', message),
  notFound: (message = 'The requested resource was not found.') =>
    new ApiError(404, 'NOT_FOUND', message),
  methodNotAllowed: (message = 'HTTP method is not allowed for this endpoint.') =>
    new ApiError(405, 'METHOD_NOT_ALLOWED', message),
  conflict: (message = 'The request conflicts with the current resource state.', fieldErrors?: Record<string, string>) =>
    new ApiError(409, 'CONFLICT', message, fieldErrors),
  expired: (message = 'This invitation link has expired.') =>
    new ApiError(410, 'EXPIRED', message),
  revoked: (message = 'This invitation link is no longer active.') =>
    new ApiError(410, 'REVOKED', message),
  payloadTooLarge: (message = 'Request body exceeds the maximum permitted size.') =>
    new ApiError(413, 'PAYLOAD_TOO_LARGE', message),
  unsupportedMediaType: (message = 'Content-Type must be application/json.') =>
    new ApiError(415, 'UNSUPPORTED_MEDIA_TYPE', message),
  deadlinePassed: (message = 'The RSVP deadline has passed. Please contact our coordinator.') =>
    new ApiError(422, 'DEADLINE_PASSED', message),
  rateLimited: (message = 'Too many requests. Please wait a moment and try again.') =>
    new ApiError(429, 'RATE_LIMITED', message),
  notConfigured: (message = 'Server configuration is incomplete.') =>
    new ApiError(503, 'NOT_CONFIGURED', message),
  notImplemented: (message = 'This endpoint is not implemented yet.') =>
    new ApiError(501, 'NOT_IMPLEMENTED', message),
  dependencyUnavailable: (message = 'A required backend dependency is currently unavailable.') =>
    new ApiError(503, 'DEPENDENCY_UNAVAILABLE', message),
  internal: (message = 'An unexpected server error occurred.') =>
    new ApiError(500, 'INTERNAL_ERROR', message),
} as const;
