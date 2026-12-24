import { permissionsForRole } from '@/domain/permissions';
import type { Permission, Role, Session } from '@/types';
import { ServiceError } from '../errors';
import { getDb } from './db';

/**
 * DEMO session handling — NOT authentication.
 * Anyone can pick any role; nothing is verified and nothing is protected.
 * It exists so the dashboard's role-aware UI can be demonstrated.
 */
const KEY = 'ai:demo-session';
const SESSION_HOURS = 8;

export function readDemoSession(): Session | null {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (!raw) return null;
    const s = JSON.parse(raw) as Session;
    if (new Date(s.expiresAt).getTime() < Date.now()) {
      sessionStorage.removeItem(KEY);
      return null;
    }
    return s;
  } catch {
    return null;
  }
}

export function createDemoSession(role: Role): Session {
  const user = getDb().users.find((u) => u.role === role) ?? getDb().users[0]!;
  const now = Date.now();
  const session: Session = {
    kind: 'demo',
    user: { ...user, role },
    permissions: permissionsForRole(role),
    issuedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + SESSION_HOURS * 3_600_000).toISOString(),
  };
  sessionStorage.setItem(KEY, JSON.stringify(session));
  return session;
}

export function clearDemoSession() {
  sessionStorage.removeItem(KEY);
}

/** Mimics the server-side check a real API must perform on every request. */
export function requireSession(permission?: Permission): Session {
  const session = readDemoSession();
  if (!session) throw new ServiceError('UNAUTHENTICATED', 'Your session has ended. Please sign in again.');
  if (permission && !session.permissions.includes(permission))
    throw new ServiceError('FORBIDDEN', 'Your role does not allow this action.');
  return session;
}

export const actorFromSession = (s: Session) => ({ kind: 'user' as const, id: s.user.id, name: s.user.name });
