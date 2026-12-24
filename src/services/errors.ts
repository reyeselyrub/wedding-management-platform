/**
 * Typed service errors. Both the mock layer and the future HTTP layer throw
 * these, so UI code can render the right state without knowing the transport.
 *
 * Phase 2 mapping suggestion (see BACKEND_INTEGRATION.md):
 *   400 → VALIDATION   401 → UNAUTHENTICATED   403 → FORBIDDEN   404 → NOT_FOUND
 *   409 → CONFLICT     410 → EXPIRED / REVOKED  422 → DEADLINE_PASSED
 *   429 → RATE_LIMITED 5xx/offline → NETWORK
 */
export type ServiceErrorCode =
  | 'NOT_FOUND'
  | 'EXPIRED'
  | 'REVOKED'
  | 'VALIDATION'
  | 'DEADLINE_PASSED'
  | 'CONFLICT'
  | 'UNAUTHENTICATED'
  | 'FORBIDDEN'
  | 'RATE_LIMITED'
  | 'NETWORK'
  | 'NOT_CONFIGURED'
  | 'UNKNOWN';

export class ServiceError extends Error {
  readonly code: ServiceErrorCode;
  readonly fieldErrors: Record<string, string>;

  constructor(code: ServiceErrorCode, message: string, fieldErrors: Record<string, string> = {}) {
    super(message);
    this.name = 'ServiceError';
    this.code = code;
    this.fieldErrors = fieldErrors;
  }
}

export const isServiceError = (e: unknown): e is ServiceError => e instanceof ServiceError;

export function errorMessage(e: unknown): string {
  if (isServiceError(e)) return e.message;
  if (e instanceof Error) return e.message;
  return 'Something went wrong.';
}
