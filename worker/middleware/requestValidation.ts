import type { MiddlewareHandler } from 'hono';
import { Errors } from '../errors/apiError';
import type { WorkerAppEnv } from '../types/context';

const BODY_METHODS = new Set(['POST', 'PUT', 'PATCH']);

function isJsonContentType(headerValue: string | undefined): boolean {
  if (!headerValue) return false;
  const mediaType = headerValue.split(';')[0]?.trim().toLowerCase() ?? '';
  return mediaType === 'application/json' || mediaType.endsWith('+json');
}

/**
 * Enforces:
 * - Maximum request body size (`413 PAYLOAD_TOO_LARGE`), checked via both
 *   `Content-Length` AND actual streamed byte count (prevents chunked bypasses).
 * - Strict `Content-Type: application/json` on body-bearing requests (`415`).
 * - Safe JSON parsing (`400 VALIDATION` on malformed JSON).
 */
export function jsonBodyGuardMiddleware(overrideMaxBytes?: number): MiddlewareHandler<WorkerAppEnv> {
  return async (c, next) => {
    const method = c.req.method.toUpperCase();
    if (!BODY_METHODS.has(method)) {
      await next();
      return;
    }

    const config = c.get('config');
    const maxBytes = overrideMaxBytes ?? config?.maxBodyBytes ?? 131_072;

    const contentLengthHeader = c.req.header('Content-Length');
    if (contentLengthHeader !== undefined) {
      const declaredLength = Number.parseInt(contentLengthHeader, 10);
      if (Number.isNaN(declaredLength) || declaredLength < 0) {
        throw Errors.validation('Invalid Content-Length header.');
      }
      if (declaredLength > maxBytes) {
        throw Errors.payloadTooLarge();
      }
    }

    const contentType = c.req.header('Content-Type');
    if (!isJsonContentType(contentType)) {
      throw Errors.unsupportedMediaType();
    }

    // Stream-read bytes with hard cap so chunked transfers cannot exhaust Worker memory.
    const bodyStream = c.req.raw.body;
    if (!bodyStream) {
      c.set('parsedJsonBody', undefined);
      await next();
      return;
    }

    const reader = bodyStream.getReader();
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;

    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          totalBytes += value.byteLength;
          if (totalBytes > maxBytes) {
            await reader.cancel();
            throw Errors.payloadTooLarge();
          }
          chunks.push(value);
        }
      }
    } finally {
      reader.releaseLock();
    }

    if (totalBytes === 0) {
      c.set('parsedJsonBody', undefined);
      await next();
      return;
    }

    const combined = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) {
      combined.set(chunk, offset);
      offset += chunk.byteLength;
    }

    const rawText = new TextDecoder('utf-8').decode(combined);
    try {
      const parsed: unknown = JSON.parse(rawText);
      c.set('parsedJsonBody', parsed);
    } catch {
      throw Errors.validation('Request body contains malformed JSON.');
    }

    await next();
  };
}

/**
 * Explicit HTTP method restriction returning `405 Method Not Allowed` with
 * an RFC-compliant `Allow` header.
 */
export function allowMethods(allowed: readonly string[]): MiddlewareHandler<WorkerAppEnv> {
  const normalized = new Set(allowed.map((m) => m.toUpperCase()));
  const allowHeader = Array.from(normalized).join(', ');

  return async (c, next) => {
    if (!normalized.has(c.req.method.toUpperCase())) {
      c.header('Allow', allowHeader);
      throw Errors.methodNotAllowed(`Method ${c.req.method.toUpperCase()} is not allowed for this endpoint.`);
    }
    await next();
  };
}
