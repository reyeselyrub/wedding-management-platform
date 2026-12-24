/**
 * ⚠️  DEMO PERSISTENCE ONLY ⚠️
 * The mock "database" lives in memory and is mirrored to localStorage so a
 * presenter's changes survive a refresh. This is NOT production storage:
 * it is per-browser, unencrypted, user-editable and has no access control.
 * Phase 2 replaces every caller of this module with HTTP calls.
 */
import { buildSeed, SCHEMA_VERSION } from '@/data/demo/buildSeed';
import type { WeddingPartyMember } from '@/types';
import type { MockDatabase } from './schema';

const STORAGE_KEY = 'ai:demo-db';
let db: MockDatabase | null = null;
const listeners = new Set<() => void>();

function load(): MockDatabase {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as MockDatabase;
      if (parsed.schemaVersion === SCHEMA_VERSION) return migrate(parsed);
    }
  } catch {
    /* corrupted or unavailable storage → reseed */
  }
  return buildSeed();
}

/**
 * Small in-place content fixes for demo data saved by an earlier version, so
 * a presenter's own changes are kept instead of reseeding everything.
 */
function migrate(d: MockDatabase): MockDatabase {
  // Update 2: the shared parents' cards name both parents.
  const roles: Record<string, WeddingPartyMember['role']> = { 'Parent of the Bride': 'Parents of the Bride', 'Parent of the Groom': 'Parents of the Groom' };
  for (const m of d.wedding.weddingParty ?? []) if (m.portraitKeys?.length === 2 && roles[m.role]) m.role = roles[m.role]!;
  return d;
}

export function getDb(): MockDatabase {
  if (!db) db = load();
  return db;
}

/** Apply a mutation and persist. Returns the mutation's result. */
export function mutate<T>(fn: (d: MockDatabase) => T): T {
  const result = fn(getDb());
  persist();
  return result;
}

function persist() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(db));
  } catch {
    /* quota exceeded / private mode — keep working in memory */
  }
  listeners.forEach((l) => l());
}

export function resetDemoDatabase() {
  db = buildSeed();
  persist();
}

export function subscribeDb(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
