import type { LogLevel } from '../config/env';

/**
 * Structured JSON logger with mandatory deep sensitive-field redaction.
 *
 * Never logs cookies, authorization headers, JWTs, invitation tokens, passwords,
 * TOTP codes, Supabase keys, guest emails/phones, or dietary notes.
 */

const LEVEL_PRIORITY: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

const SENSITIVE_KEY_PATTERN =
  /(authorization|cookie|set-cookie|csrf|password|passwd|secret|token|apikey|api_?key|service_?role|anon_?key|totp|otp|mfa_?code|email|phone|dietary|allerg|encryption_?key|private_?key|session_?id|jwt|bearer|token_?hash|token_?ciphertext|token_?nonce|qr_?code|otpauth|recovery_?code|webhook_?secret|svix_?signature|body_?html|body_?text|message_?body)/i;

const JWT_LIKE_PATTERN = /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g;
const BEARER_PATTERN = /\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi;
const EMAIL_PATTERN = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const INVITE_URL_TOKEN_PATTERN = /(\/invite\/)[A-Za-z0-9_-]{20,}/gi;
const OTPAUTH_URI_PATTERN = /otpauth:\/\/[^\s"']+/gi;

export const REDACTED = '[REDACTED]';

function sanitizeString(value: string): string {
  return value
    .replace(BEARER_PATTERN, `Bearer ${REDACTED}`)
    .replace(JWT_LIKE_PATTERN, REDACTED)
    .replace(INVITE_URL_TOKEN_PATTERN, `$1${REDACTED}`)
    .replace(OTPAUTH_URI_PATTERN, REDACTED)
    .replace(EMAIL_PATTERN, REDACTED);
}

export function redactSensitiveData(value: unknown, depth = 0): unknown {
  if (depth > 8) return '[TRUNCATED]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return sanitizeString(value);
  if (typeof value === 'number' || typeof value === 'boolean') return value;

  if (value instanceof Error) {
    return {
      name: value.name,
      message: sanitizeString(value.message),
    };
  }

  if (Array.isArray(value)) {
    return value.map((item) => redactSensitiveData(item, depth + 1));
  }

  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_PATTERN.test(key)) {
        out[key] = REDACTED;
      } else {
        out[key] = redactSensitiveData(entry, depth + 1);
      }
    }
    return out;
  }

  return String(value);
}

export interface LogEntry {
  readonly timestamp: string;
  readonly level: LogLevel;
  readonly event: string;
  readonly requestId?: string;
  readonly details?: Record<string, unknown>;
}

export interface Logger {
  debug(event: string, details?: Record<string, unknown>): void;
  info(event: string, details?: Record<string, unknown>): void;
  warn(event: string, details?: Record<string, unknown>): void;
  error(event: string, details?: Record<string, unknown>): void;
}

export type LogSink = (entry: LogEntry) => void;

const defaultSink: LogSink = (entry) => {
  const line = JSON.stringify(entry);
  if (entry.level === 'error') console.error(line);
  else if (entry.level === 'warn') console.warn(line);
  else console.log(line);
};

export function createLogger(
  minLevel: LogLevel = 'info',
  requestId?: string,
  sink: LogSink = defaultSink,
): Logger {
  const emit = (level: LogLevel, event: string, details?: Record<string, unknown>) => {
    if (LEVEL_PRIORITY[level] < LEVEL_PRIORITY[minLevel]) return;
    const entry: LogEntry = {
      timestamp: new Date().toISOString(),
      level,
      event: sanitizeString(event),
      ...(requestId ? { requestId } : {}),
      ...(details ? { details: redactSensitiveData(details) as Record<string, unknown> } : {}),
    };
    sink(entry);
  };

  return {
    debug: (event, details) => emit('debug', event, details),
    info: (event, details) => emit('info', event, details),
    warn: (event, details) => emit('warn', event, details),
    error: (event, details) => emit('error', event, details),
  };
}
