import type { ID, ISODateTime } from './common';
import type { AgeGroup, Household } from './guest';
import type { MealCategory } from './wedding';

export interface MealSelection {
  guestId: ID;
  mealOptionId: ID;
  category: MealCategory;
}

export interface RsvpGuestResponse {
  guestId: ID;
  attending: boolean;
  mealOptionId?: ID;
  dietaryRestrictions?: string;
}

export interface RsvpPlusOneResponse {
  /** Guest id once the server has created the plus-one record. */
  guestId?: ID;
  fullName: string;
  mealOptionId?: ID;
  dietaryRestrictions?: string;
}

export interface SongSuggestion {
  title: string;
  artist: string;
}

/** What the guest submits. The server re-validates every field. */
export interface RsvpSubmission {
  responses: RsvpGuestResponse[];
  /** Present only when the invitation allows a plus-one AND the guest is bringing one. */
  plusOne: RsvpPlusOneResponse | null;
  song: SongSuggestion | null;
  message: string;
  /** Guest ticked the explicit confirmation on the review screen. */
  confirmed: true;
  /** Phase 5 optimistic concurrency revision (0 for initial submission). */
  expectedRevision?: number;
  /** Optional target event ID when scoped to a specific event. */
  eventId?: ID;
  /** Phase 5 idempotency key for safe retries without duplicates. */
  idempotencyKey?: string;
}

export interface RSVP extends Omit<RsvpSubmission, 'confirmed' | 'expectedRevision' | 'idempotencyKey'> {
  id: ID;
  invitationId: ID;
  householdId: ID;
  submittedAt: ISODateTime;
  updatedAt: ISODateTime;
  /** Incremented on every edit — used for optimistic concurrency. */
  revision: number;
  /** Distinguishes guest-submitted responses from administrative entries. */
  source?: 'guest' | 'team' | 'system';
}

export type SongModerationStatus = 'pending' | 'approved' | 'rejected';

export interface SongRequest {
  id: ID;
  householdId: ID;
  requestedBy: string;
  title: string;
  artist: string;
  createdAt: ISODateTime;
  updatedAt?: ISODateTime;
  moderationStatus?: SongModerationStatus;
  moderatedAt?: ISODateTime | null;
  archivedAt?: ISODateTime | null;
  version?: number;
}

export interface GuestMessage {
  id: ID;
  householdId: ID;
  authorName: string;
  body: string;
  createdAt: ISODateTime;
  updatedAt?: ISODateTime;
  readAt?: ISODateTime | null;
  archivedAt?: ISODateTime | null;
  version?: number;
}

/** Minimal member view a guest is allowed to see about their own invitation. */
export interface InvitedMember {
  guestId: ID;
  firstName: string;
  lastName: string;
  ageGroup: AgeGroup;
}

/**
 * What resolving an invitation token returns to the guest-facing site.
 * Deliberately excludes email, phone, notes and anything about other households.
 */
export interface InvitationContext {
  invitationId: ID;
  household: Pick<Household, 'id' | 'salutation' | 'seatsAllocated' | 'plusOneAllowed'>;
  members: InvitedMember[];
  rsvp: RSVP | null;
  rsvpOpen: boolean;
  canEdit: boolean;
}
