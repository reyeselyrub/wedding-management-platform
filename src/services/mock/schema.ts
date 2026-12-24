import type {
  AuditEvent,
  EmailRecord,
  Guest,
  GuestMessage,
  Household,
  Invitation,
  RSVP,
  SeatAssignment,
  SongRequest,
  Table,
  User,
  Wedding,
} from '@/types';

/**
 * Shape of the in-browser demo "database". Mirrors the tables a real backend
 * would have (see BACKEND_INTEGRATION.md → Suggested schema).
 */
export interface MockDatabase {
  schemaVersion: number;
  seededAt: string;
  wedding: Wedding;
  households: Household[];
  guests: Guest[];
  invitations: Invitation[];
  rsvps: RSVP[];
  songRequests: SongRequest[];
  messages: GuestMessage[];
  tables: Table[];
  seats: SeatAssignment[];
  audit: AuditEvent[];
  emails: EmailRecord[];
  users: User[];
}
