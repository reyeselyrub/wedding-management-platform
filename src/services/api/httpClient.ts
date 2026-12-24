import { appConfig } from '@/config/app.config';
import { ServiceError, type ServiceErrorCode } from '../errors';

/**
 * Starting point for Phase 2 HTTP service implementations.
 * Nothing in Phase 1 calls this — `services/index.ts` refuses to start in
 * `api` mode until real implementations exist (see BACKEND_INTEGRATION.md).
 *
 * Conventions expected from the backend:
 *  - JSON bodies, errors as `{ code, message, fieldErrors? }`
 *  - Session via httpOnly Secure SameSite cookie (credentials: 'include')
 *  - CSRF token echoed in `X-CSRF-Token` for state-changing requests
 */
const STATUS_TO_CODE: Record<number, ServiceErrorCode> = {
  400: 'VALIDATION',
  401: 'UNAUTHENTICATED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  405: 'FORBIDDEN',
  409: 'CONFLICT',
  410: 'EXPIRED',
  413: 'VALIDATION',
  415: 'VALIDATION',
  422: 'DEADLINE_PASSED',
  429: 'RATE_LIMITED',
  501: 'NOT_CONFIGURED',
  503: 'NETWORK',
};

const KNOWN_SERVICE_ERROR_CODES = new Set<ServiceErrorCode>([
  'NOT_FOUND',
  'EXPIRED',
  'REVOKED',
  'VALIDATION',
  'DEADLINE_PASSED',
  'CONFLICT',
  'UNAUTHENTICATED',
  'FORBIDDEN',
  'RATE_LIMITED',
  'NETWORK',
  'NOT_CONFIGURED',
  'UNKNOWN',
]);

const API_CODE_TO_SERVICE_CODE: Readonly<Record<string, ServiceErrorCode>> = {
  METHOD_NOT_ALLOWED: 'FORBIDDEN',
  PAYLOAD_TOO_LARGE: 'VALIDATION',
  UNSUPPORTED_MEDIA_TYPE: 'VALIDATION',
  NOT_IMPLEMENTED: 'NOT_CONFIGURED',
  DEPENDENCY_UNAVAILABLE: 'NETWORK',
  INTERNAL_ERROR: 'NETWORK',
};

let csrfToken: string | null = null;
export const setCsrfToken = (token: string | null) => {
  csrfToken = token;
};
export const getCsrfToken = (): string | null => csrfToken;
export const clearCsrfToken = () => {
  csrfToken = null;
};

// Strictly separate in-memory CSRF token for isolated guest invitation sessions (never persisted in browser storage).
let guestCsrfToken: string | null = null;
export const setGuestCsrfToken = (token: string | null) => {
  guestCsrfToken = token;
};
export const getGuestCsrfToken = (): string | null => guestCsrfToken;
export const clearGuestCsrfToken = () => {
  guestCsrfToken = null;
};

function mapErrorCode(rawCode: unknown, status: number): ServiceErrorCode {
  if (typeof rawCode === 'string') {
    if (KNOWN_SERVICE_ERROR_CODES.has(rawCode as ServiceErrorCode)) {
      return rawCode as ServiceErrorCode;
    }
    const mapped = API_CODE_TO_SERVICE_CODE[rawCode];
    if (mapped) return mapped;
  }
  return STATUS_TO_CODE[status] ?? (status >= 500 ? 'NETWORK' : 'UNKNOWN');
}

export async function http<T>(path: string, init: RequestInit = {}): Promise<T> {
  const method = (init.method ?? 'GET').toUpperCase();
  const isSafeMethod = method === 'GET' || method === 'HEAD' || method === 'OPTIONS';
  let response: Response;
  try {
    response = await fetch(`${appConfig.apiBaseUrl}${path}`, {
      ...init,
      credentials: 'include',
      headers: {
        Accept: 'application/json',
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
        ...(!isSafeMethod && csrfToken ? { 'X-CSRF-Token': csrfToken } : {}),
        ...init.headers,
      },
    });
  } catch {
    throw new ServiceError('NETWORK', 'We couldn’t reach the server. Please check your connection and try again.');
  }
  if (response.status === 204) return undefined as T;
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    const code = mapErrorCode(body?.code, response.status);
    throw new ServiceError(code, body?.message ?? 'Something went wrong.', body?.fieldErrors ?? {});
  }
  return body as T;
}

export async function httpText(path: string, init: RequestInit = {}): Promise<{ text: string; headers: Headers }> {
  const method = (init.method ?? 'GET').toUpperCase();
  const isSafeMethod = method === 'GET' || method === 'HEAD' || method === 'OPTIONS';
  let response: Response;
  try {
    response = await fetch(`${appConfig.apiBaseUrl}${path}`, {
      ...init,
      credentials: 'include',
      headers: {
        ...(!isSafeMethod && csrfToken ? { 'X-CSRF-Token': csrfToken } : {}),
        ...init.headers,
      },
    });
  } catch {
    throw new ServiceError('NETWORK', 'We couldn’t reach the server. Please check your connection and try again.');
  }
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    const code = mapErrorCode(body?.code, response.status);
    throw new ServiceError(code, body?.message ?? 'Something went wrong.', body?.fieldErrors ?? {});
  }
  return { text: await response.text(), headers: response.headers };
}
