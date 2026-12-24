import type { AuditEvent } from './audit';
import type { ID, ISODateTime } from './common';
import type { Guest, Household, Invitation, InvitationStatus } from './guest';
import type { RSVP } from './rsvp';
import type { MealCategory } from './wedding';

export type GuestRsvpStatus = 'attending' | 'declined' | 'pending';

/** Denormalised row the guest table renders (Phase 2: a read model / SQL view). */
export interface GuestRow {
  guest: Guest;
  household: Household;
  invitation: Invitation;
  rsvpStatus: GuestRsvpStatus;
  mealOptionId?: ID;
  mealLabel?: string;
  mealCategory?: MealCategory;
  dietary?: string;
  tableId?: ID;
  tableName?: string;
  /** Seats the household has confirmed (attending guests incl. plus-one). */
  householdSeatsConfirmed: number;
}

export interface InvitationRow {
  invitation: Invitation;
  household: Household;
  primaryGuest: Guest;
  guestCount: number;
  rsvp: RSVP | null;
  link: string;
  needsFollowUp: boolean;
}

export interface DashboardStats {
  invited: number;
  householdsInvited: number;
  householdsResponded: number;
  confirmedHouseholds: number;
  attending: number;
  declined: number;
  pending: number;
  plusOnes: number;
  mealsSelected: number;
  dietaryRestrictions: number;
  responseRate: number;
}

export interface DashboardTask {
  id: ID;
  title: string;
  detail: string;
  due?: ISODateTime;
  tone: 'urgent' | 'soon' | 'info';
  href: string;
}

export interface DashboardAnalytics {
  timeZone: string;
  generatedAt: ISODateTime;
  attendance: {
    invited: number;
    attending: number;
    declined: number;
    pending: number;
    confirmedPlusOnes: number;
    responseRate: number;
    acceptanceRate: number;
    householdCompletionRate: number;
    byEvent: Array<{
      eventId: ID;
      title: string;
      kind: string;
      attending: number;
      declined: number;
      pending: number;
    }>;
  };
  invitations: {
    eligibleHouseholds: number;
    generated: number;
    notGenerated: number;
    notSent: number;
    sent: number;
    opened: number;
    responded: number;
    deliveryFailed: number;
    expired: number;
    revoked: number;
    replaced: number;
  };
  meals: {
    confirmedAttendees: number;
    selected: number;
    missingSelections: number;
    archivedSelections: number;
    dietaryCount: number;
    completionRate: number;
    byOption: Array<{ optionId: ID; label: string; category: string; count: number; active: boolean }>;
  };
  seating: {
    confirmedAttendees: number;
    seatedAttendees: number;
    unassignedAttendees: number;
    tableCount: number;
    totalCapacity: number;
    occupiedSeats: number;
    remainingSeats: number;
    fullTablesCount: number;
    overCapacityTablesCount: number;
    completionRate: number;
  };
  songsAndMessages: {
    totalSongRequests: number;
    uniqueSongs: number;
    approvedSongs: number;
    pendingSongs: number;
    rejectedSongs: number;
    approvedPlaylistCount: number;
    messageCount: number | null;
    unreadMessageCount: number | null;
    privateMessagesAuthorized: boolean;
  };
  progress: {
    invitationsPreparedPct: number;
    rsvpCompletionPct: number;
    mealsSelectedPct: number;
    seatingAssignedPct: number;
  };
}

export interface DashboardOverview {
  stats: DashboardStats;
  recentResponses: Array<{ householdId: ID; householdName: string; at: ISODateTime; attending: number; declined: number }>;
  activity: AuditEvent[];
  tasks: DashboardTask[];
  analytics?: DashboardAnalytics;
}

export interface MealSummary {
  totals: Array<{ category: MealCategory; label: string; count: number }>;
  byOption: Array<{ optionId: ID; label: string; category: MealCategory; count: number; active: boolean }>;
  dietary: Array<{ guestId?: ID; guestName: string; householdName: string; restriction: string; mealLabel?: string; tableName?: string }>;
  missingSelections: number;
  confirmedAttendees?: number;
  attendingWithMeal?: number;
  archivedSelectionsCount?: number;
  confirmedPlusOnes?: number;
  declinedGuests?: number;
  pendingGuests?: number;
}

export interface InvitationStatusCount {
  status: InvitationStatus;
  count: number;
}
