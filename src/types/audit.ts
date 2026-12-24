import type { ID, ISODateTime } from './common';

export type AuditEventType =
  | 'invitation.created'
  | 'invitation.bulk_created'
  | 'invitation.link_retrieved'
  | 'invitation.sent'
  | 'invitation.opened'
  | 'invitation.delivery_failed'
  | 'invitation.resent'
  | 'invitation.revoked'
  | 'invitation.rotated'
  | 'reminder.sent'
  | 'rsvp.submitted'
  | 'rsvp.updated'
  | 'rsvp.admin_updated'
  | 'rsvp.deadline_override'
  | 'guest.updated'
  | 'guest.archived'
  | 'guest.restored'
  | 'guest.moved_household'
  | 'guest.imported'
  | 'guest.created'
  | 'household.created'
  | 'household.updated'
  | 'household.primary_changed'
  | 'meal.created'
  | 'meal.updated'
  | 'meal.deactivated'
  | 'meal.reactivated'
  | 'meal.reordered'
  | 'meal.deleted'
  | 'plusone.permission_changed'
  | 'seating.updated'
  | 'seating.table_created'
  | 'seating.table_updated'
  | 'seating.table_deleted'
  | 'seating.assigned'
  | 'seating.transferred'
  | 'seating.unassigned'
  | 'seating.bulk_assigned'
  | 'seating.auto_unassigned'
  | 'song.approved'
  | 'song.rejected'
  | 'song.moderation_reset'
  | 'song.archived'
  | 'song.restored'
  | 'song.deleted'
  | 'message.archived'
  | 'message.restored'
  | 'message.deleted'
  | 'data.exported'
  | 'website.updated'
  | 'wedding.settings_updated'
  | 'email.queued'
  | 'email.scheduled'
  | 'email.cancelled'
  | 'email.retried'
  | 'email.template_updated'
  | 'email.bounced'
  | 'email.complained'
  | 'email.suppression_lifted';

export interface AuditActor {
  kind: 'guest' | 'user' | 'system';
  id?: ID;
  name: string;
}

/**
 * Append-only event. Phase 2: written server-side in the same transaction as the change,
 * never editable or deletable through the API.
 */
export interface AuditEvent {
  id: ID;
  type: AuditEventType;
  at: ISODateTime;
  actor: AuditActor;
  householdId?: ID;
  invitationId?: ID;
  summary: string;
}

export type ReminderKind = 'invitation' | 'rsvp_deadline' | 'wedding_week' | 'announcement';

export type EmailRecordStatus =
  | 'simulated'
  | 'scheduled'
  | 'queued'
  | 'processing'
  | 'accepted'
  | 'sent'
  | 'delivered'
  | 'temporarily_failed'
  | 'permanently_failed'
  | 'bounced'
  | 'complained'
  | 'cancelled'
  | 'unknown_outcome';

export interface EmailDeliveryItem {
  id: ID;
  batchId: ID;
  householdId?: ID;
  householdName?: string;
  invitationId?: ID;
  kind: string;
  audience?: string;
  subject: string;
  recipientEmail: string;
  status: EmailRecordStatus;
  providerMode: string;
  scheduledFor: ISODateTime;
  sentAt?: ISODateTime | null;
  deliveredAt?: ISODateTime | null;
  bouncedAt?: ISODateTime | null;
  cancelledAt?: ISODateTime | null;
  attemptCount: number;
  maxAttempts: number;
  failureCode?: string | null;
  errorReason?: string | null;
  createdAt: ISODateTime;
  createdBy: string;
}

export interface EmailRecord {
  id: ID;
  kind: ReminderKind | 'test' | 'rsvp_confirmation' | 'rsvp_update' | 'invitation_reminder' | 'schedule_update' | 'venue_update' | 'thank_you' | 'owner_rsvp_alert';
  subject: string;
  recipientCount: number;
  householdIds: ID[];
  status: EmailRecordStatus;
  providerMode?: string;
  scheduledFor?: ISODateTime;
  createdAt: ISODateTime;
  createdBy: string;
  deliveries?: EmailDeliveryItem[];
}
