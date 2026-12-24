import type { ID, ISODateTime } from './common';

export type AgeGroup = 'adult' | 'child';

export interface Guest {
  id: ID;
  householdId: ID;
  firstName: string;
  lastName: string;
  email?: string;
  phone?: string;
  ageGroup: AgeGroup;
  /** Main contact for the household. */
  isPrimary: boolean;
  /** Set when this guest record represents a named plus-one; points to the host guest. */
  plusOneOf?: ID;
  notes?: string;
  /** Guest-level dietary / allergy notes recorded by the couple or team prior to/alongside RSVP. */
  dietaryNotes?: string;
  archived: boolean;
  createdAt: ISODateTime;
}

export interface Household {
  id: ID;
  /** Admin-facing name, e.g. "Bennett household". */
  name: string;
  /** Guest-facing greeting, e.g. "Sophia" or "Sophia & Daniel". */
  salutation: string;
  /** Total seats reserved for this household, including an optional plus-one. */
  seatsAllocated: number;
  plusOneAllowed: boolean;
  /** Free-form tags for filtering (family, university, work…). */
  tags: string[];
  /** Optional summary metadata hydrated by the backend household directory. */
  activeGuestCount?: number;
  primaryGuestId?: ID | null;
}

/** A plus-one as exposed to the API — backed by a Guest with `plusOneOf` set. */
export interface PlusOne {
  id: ID;
  householdId: ID;
  hostGuestId: ID;
  guestId: ID;
  fullName: string;
}

export type InvitationStatus =
  | 'not_sent'
  | 'sent'
  | 'opened'
  | 'rsvp_complete'
  | 'declined'
  | 'delivery_failed'
  | 'revoked'
  | 'replaced';

export interface Invitation {
  id: ID;
  householdId: ID;
  /**
   * Opaque, unguessable token (Phase 4B: 256 bits CSPRNG, SHA-256 hashed + AES-256-GCM encrypted server-side).
   * Always empty string in API list responses; usable links are fetched only via explicit authorized POST /:id/link.
   */
  token: string;
  /** Readable alias that exists ONLY in demo mode, e.g. `demo-sophia`. */
  demoAlias?: string;
  status: InvitationStatus;
  sentAt?: ISODateTime;
  openedAt?: ISODateTime;
  lastReminderAt?: ISODateTime;
  lastAccessedAt?: ISODateTime;
  accessCount?: number;
  deliveryMode?: 'manual_link' | 'local_mailpit' | 'resend';
  expiresAt: ISODateTime;
  revokedAt?: ISODateTime;
  revokedReason?: string;
  replacedByInvitationId?: ID;
  createdAt?: ISODateTime;
  version?: number;
}
