/**
 * Phase 3A & 3B Authentication, Session, and Authorization Interfaces.
 */

export type WeddingRole = 'owner' | 'partner' | 'planner' | 'coordinator' | 'viewer';

export type Permission =
  | 'guests.manage'
  | 'rsvps.manage'
  | 'seating.manage'
  | 'website.edit'
  | 'communications.send'
  | 'data.export'
  | 'users.manage'
  | 'settings.manage';

export type AuthAssuranceLevel = 'aal1' | 'aal2';

export interface WeddingMembershipSummary {
  readonly weddingId: string;
  readonly weddingSlug: string;
  readonly weddingTitle: string;
  readonly role: WeddingRole;
  readonly permissions: readonly Permission[];
}

export interface AuthenticatedPrincipal {
  readonly userId: string;
  readonly email: string;
  readonly fullName: string;
  readonly weddingId: string;
  readonly role: WeddingRole;
  readonly permissions: readonly Permission[];
  readonly memberships: readonly WeddingMembershipSummary[];
  readonly aal: AuthAssuranceLevel;
  readonly sessionId: string;
  readonly sessionIdHashHex: string;
  readonly sessionVersion: number;
  readonly csrfTokenHashHex: string;
  /** Verified Supabase JWT forwarded ONLY to request-scoped PostgREST/RLS calls (never logged or returned). */
  readonly verifiedAccessToken: string;
}

export type AuthContext =
  | { readonly kind: 'anonymous' }
  | { readonly kind: 'authenticated'; readonly principal: AuthenticatedPrincipal };

export interface SessionResolver {
  resolve(request: Request): Promise<AuthContext>;
}

/**
 * Fail-closed anonymous session resolver used when auth config is absent.
 */
export const failClosedSessionResolver: SessionResolver = {
  async resolve(_request: Request): Promise<AuthContext> {
    return { kind: 'anonymous' };
  },
};
