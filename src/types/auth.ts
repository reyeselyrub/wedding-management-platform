import type { ID, ISODateTime } from './common';

export type Role = 'owner' | 'partner' | 'planner' | 'coordinator' | 'viewer';

export type Permission =
  | 'guests.manage'
  | 'rsvps.manage'
  | 'seating.manage'
  | 'website.edit'
  | 'communications.send'
  | 'data.export'
  | 'users.manage'
  | 'settings.manage';

export interface User {
  id: ID;
  name: string;
  email: string;
  role: Role;
  status: 'active' | 'invited';
  lastActiveAt?: ISODateTime;
}

export type AuthAssuranceLevel = 'aal1' | 'aal2';

export interface WeddingMembershipSummary {
  readonly weddingId: ID;
  readonly weddingSlug: string;
  readonly weddingTitle: string;
  readonly role: Role;
  readonly permissions: readonly Permission[];
}

export interface MfaPendingState {
  readonly aal: 'aal1';
  readonly user: {
    readonly id: ID;
    readonly name: string;
    readonly email: string;
  };
  readonly issuedAt: ISODateTime;
  readonly expiresAt: ISODateTime;
}

export interface MfaFactorSummary {
  readonly id: ID;
  readonly friendlyName: string;
  readonly factorType: 'totp';
  readonly status: 'verified' | 'unverified';
  readonly createdAt: ISODateTime;
}

export interface MfaStatusResponse {
  readonly aal: AuthAssuranceLevel;
  readonly mfaRequired: boolean;
  readonly hasVerifiedFactor: boolean;
  readonly verifiedFactors: readonly MfaFactorSummary[];
  readonly unverifiedFactors: readonly MfaFactorSummary[];
}

export interface MfaEnrollmentChallenge {
  readonly factorId: ID;
  readonly friendlyName: string;
  readonly qrCodeSvg: string;
  readonly secret: string;
  readonly uri: string;
}

export interface MfaChallengeInfo {
  readonly factorId: ID;
  readonly challengeId: ID;
  readonly expiresAt: ISODateTime;
}

export interface MfaRecoveryTicket {
  readonly status: 'pending' | 'already_pending';
  readonly ticketId: ID;
  readonly requestedAt: ISODateTime;
  readonly expiresAt: ISODateTime;
  readonly mfaBypassed: false;
  readonly instructions: string;
}

export type InvitationPreview =
  | { readonly status: 'not_found' | 'accepted' | 'revoked' | 'expired'; readonly valid: false }
  | {
      readonly status: 'pending';
      readonly valid: true;
      readonly weddingTitle: string;
      readonly maskedEmail: string;
      readonly inviteeName: string;
      readonly role: Role;
      readonly invitationKind: 'owner_provisioning' | 'team_member';
      readonly expiresAt: ISODateTime;
      readonly existingAccount: boolean;
    };

export interface TeamInvitationRecord {
  readonly id: ID;
  readonly email: string;
  readonly name: string;
  readonly role: Role;
  readonly status: 'pending' | 'accepted' | 'revoked' | 'expired';
  readonly expiresAt: ISODateTime;
  readonly resendCount: number;
  readonly lastSentAt: ISODateTime;
  readonly createdAt: ISODateTime;
}

export interface TeamOverview {
  readonly weddingId: ID;
  readonly members: User[];
  readonly invitations: TeamInvitationRecord[];
}

/**
 * A dashboard session.
 * - `kind: 'demo'` — created locally in `--mode demo`, grants nothing on any server.
 * - `kind: 'server'` — issued by the Cloudflare Worker BFF via an HttpOnly opaque cookie.
 */
export interface Session {
  kind: 'demo' | 'server';
  user: User;
  permissions: Permission[];
  issuedAt: ISODateTime;
  expiresAt: ISODateTime;
  aal?: AuthAssuranceLevel;
  mfaRequired?: boolean;
  activeWeddingId?: ID | null;
  memberships?: readonly WeddingMembershipSummary[];
}
