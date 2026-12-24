import { ServiceError } from '../errors';
import { demoSettings } from './demoSettings';

/**
 * Simulates a network round-trip so the UI's loading, error and retry states
 * are exercised honestly in the demo. Mock services never "silently succeed":
 * they validate input and can fail like a real API.
 */
export async function simulateRequest(minMs = 220, maxMs = 650): Promise<void> {
  const { slowNetwork, simulateNetworkFailure } = demoSettings.get();
  const ms = minMs + Math.random() * (maxMs - minMs) + (slowNetwork ? 1800 : 0);
  await new Promise((r) => setTimeout(r, ms));
  if (simulateNetworkFailure) {
    throw new ServiceError('NETWORK', 'We couldn’t reach the server. Please check your connection and try again.');
  }
}

/** Deep copy so callers can never mutate the mock store by reference (as with a real API). */
export const clone = <T>(value: T): T => structuredClone(value);
