import type { Context } from 'hono';
import { checkReadiness, getLivenessStatus, type PublicClientFactory } from '../services/healthService';
import type { WorkerAppEnv } from '../types/context';

export function handleLiveness(c: Context<WorkerAppEnv>) {
  c.header('Cache-Control', 'no-store');
  return c.json(getLivenessStatus(c.get('requestId')), 200);
}

export function createReadinessHandler(clientFactory?: PublicClientFactory) {
  return async (c: Context<WorkerAppEnv>) => {
    c.header('Cache-Control', 'no-store');
    const payload = await checkReadiness(
      c.get('config'),
      c.get('requestId'),
      c.get('logger'),
      clientFactory,
    );
    return c.json(payload, 200);
  };
}
