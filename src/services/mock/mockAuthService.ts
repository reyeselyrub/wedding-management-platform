import type { Role, Session, User } from '@/types';
import type { AuthService } from '../contracts';
import { ServiceError } from '../errors';
import { getDb, mutate } from './db';
import { clone, simulateRequest } from './network';
import { clearDemoSession, createDemoSession, readDemoSession, requireSession } from './session';

/**
 * ⚠️ DEMO AUTH — provides NO security.
 * Picking a role creates a local session object; nothing is verified.
 * Phase 2 must implement real authentication (password/passkey + 2FA,
 * httpOnly session cookies, expiry, CSRF protection) — see BACKEND_INTEGRATION.md.
 */
export const mockAuthService: AuthService = {
  async getSession(): Promise<Session | null> {
    return readDemoSession();
  },

  async signIn(): Promise<Session> {
    throw new ServiceError('NOT_CONFIGURED', 'Password sign-in is only available when connected to the server backend.');
  },

  async signInDemo(role: Role): Promise<Session> {
    await simulateRequest(400, 700);
    return createDemoSession(role);
  },

  async signOut(): Promise<void> {
    clearDemoSession();
  },

  async listTeam(): Promise<User[]> {
    await simulateRequest();
    requireSession();
    return clone(getDb().users);
  },

  async updateTeamMemberRole(userId: string, role: Role): Promise<User> {
    await simulateRequest();
    const session = requireSession('users.manage');
    if (userId === session.user.id) throw new ServiceError('CONFLICT', 'You cannot change your own role.');
    if (role === 'owner' && session.user.role !== 'owner') throw new ServiceError('FORBIDDEN', 'Only an owner can make someone an owner.');
    return mutate((db) => {
      const user = db.users.find((u) => u.id === userId);
      if (!user) throw new ServiceError('NOT_FOUND', 'User not found.');
      if (user.role === 'owner' && db.users.filter((u) => u.role === 'owner').length === 1)
        throw new ServiceError('CONFLICT', 'A wedding must always have at least one owner.');
      user.role = role;
      return clone(user);
    });
  },
};
