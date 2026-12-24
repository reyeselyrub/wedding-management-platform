/**
 * SERVICE CONTRACTS
 * ─────────────────
 * The UI depends ONLY on these interfaces. Phase 1 wires mock implementations
 * (services/mock); Phase 2 provides HTTP implementations with the same shape.
 * See BACKEND_INTEGRATION.md for the proposed endpoint behind each method.
 */
import type {
  AuditEvent,
  DashboardOverview,
  EditableWeddingContent,
  EmailRecord,
  Guest,
  GuestMessage,
  GuestRow,
  GuestRsvpStatus,
  Household,
  Invitation,
  InvitationContext,
  InvitationPreview,
  InvitationRow,
  MealCategory,
  MealOption,
  MealSummary,
  MfaChallengeInfo,
  MfaEnrollmentChallenge,
  MfaRecoveryTicket,
  MfaStatusResponse,
  ReminderKind,
  Role,
  RSVP,
  RsvpSubmission,
  SeatAssignment,
  SeatingPlan,
  Session,
  SongModerationStatus,
  SongRequest,
  Table,
  TableCateringSummary,
  TeamInvitationRecord,
  TeamOverview,
  User,
  Wedding,
  WeddingMembershipSummary,
} from '@/types';

export interface WeddingService {
  /** Public wedding content for the guest site and dashboard. */
  getWedding(): Promise<Wedding>;
  /** Requires `website.edit`. */
  updateWedding(content: EditableWeddingContent): Promise<Wedding>;
}

export interface BulkCreateInvitationItemResult {
  householdId: string;
  status: 'created' | 'skipped' | 'failed';
  invitationId?: string;
  reason?: string;
}

export interface BulkCreateInvitationsResult {
  createdCount: number;
  skippedCount: number;
  failedCount: number;
  results: BulkCreateInvitationItemResult[];
}

export interface RetrievedInvitationLink {
  invitationId: string;
  householdId: string;
  url: string;
  expiresAt: string;
}

export interface GuestInvitationVerificationResult {
  invitation: InvitationContext;
  wedding?: Wedding;
  sessionExpiresAt?: string;
}

export interface GuestSessionState {
  active: boolean;
  invitation?: InvitationContext;
  wedding?: Wedding;
  sessionExpiresAt?: string;
}

export interface InvitationService {
  /** Resolve an invitation token → guest-safe context. Throws NOT_FOUND / EXPIRED / REVOKED. */
  resolveToken(token: string): Promise<InvitationContext>;
  /** Phase 4B: POST token in body to verify & create an isolated HttpOnly guest session + safe wedding projection. */
  verifyGuestInvitation?(token: string): Promise<GuestInvitationVerificationResult>;
  /** Phase 4B: Validate active HttpOnly guest session on reload after sensitive URL scrubbing. */
  getActiveGuestSession?(): Promise<GuestSessionState>;
  /** Record that the guest opened their invitation (idempotent). */
  markOpened(token: string): Promise<void>;
  /** Phase 4B: Record invitation opened via verified guest session + guest CSRF header. */
  markGuestOpened?(): Promise<void>;
  /** Phase 4B: Explicitly sign out of an active guest invitation session. */
  logoutGuestSession?(): Promise<void>;
  /** Dashboard list (NEVER returns raw bearer tokens in API mode). Requires an authenticated AAL2 session. */
  listInvitations(options?: { includeInactive?: boolean }): Promise<InvitationRow[]>;
  /** Generate an invitation for one eligible household. Requires `guests.manage`. */
  createInvitation(input: { householdId: string; expiresAt?: string }): Promise<Invitation>;
  /** Bulk generate invitations for eligible households with partial-failure summary. Requires `guests.manage`. */
  bulkCreateInvitations(input: { householdIds: string[]; expiresAt?: string }): Promise<BulkCreateInvitationsResult>;
  /** Retrieve the stable usable invitation URL on demand. Requires `guests.manage` or `communications.send`. */
  retrieveInvitationLink(invitationId: string): Promise<RetrievedInvitationLink>;
  /** Revoke an active invitation and immediately invalidate guest sessions. Requires `guests.manage`. */
  revokeInvitation(invitationId: string, reason?: string): Promise<void>;
  /** Atomically replace an active invitation with a new 256-bit token and invalidate old links/sessions. Requires `guests.manage`. */
  rotateInvitation(
    invitationId: string,
    options?: { reason?: string; expiresAt?: string },
  ): Promise<{ previousInvitationId: string; invitation: Invitation }>;
  /** Fetch invitation & household audit activity. */
  getInvitationHistory(invitationId: string): Promise<AuditEvent[]>;
  /** Queue/send invitation delivery (demo simulated or local Mailpit test delivery; Phase 7 connects Resend). */
  resendInvitation(invitationId: string): Promise<AuditEvent>;
  /** Public URL for an invitation (demo mode / fallback helper). */
  invitationUrl(token: string): string;
}

export interface RsvpService {
  /** Create or replace the household's RSVP. Server validates everything again. */
  submitRsvp(token: string | null, submission: RsvpSubmission): Promise<RSVP>;
  /** Dashboard: all responses. */
  listRsvps(): Promise<RSVP[]>;
}

export interface GuestUpdate {
  firstName?: string;
  lastName?: string;
  email?: string;
  phone?: string;
  ageGroup?: 'adult' | 'child';
  notes?: string;
  dietaryNotes?: string;
}

export interface CreateHouseholdInput {
  name: string;
  salutation?: string;
  plusOneAllowed?: boolean;
  tags?: string[];
}

export interface UpdateHouseholdInput {
  name?: string;
  salutation?: string;
  plusOneAllowed?: boolean;
  tags?: string[];
  primaryGuestId?: string;
}

export type MoveGuestHouseholdInput =
  | {
      targetHouseholdId: string;
      makePrimary?: boolean;
    }
  | {
      splitToNewHousehold: {
        name: string;
        salutation?: string;
        plusOneAllowed?: boolean;
        tags?: string[];
      };
    };

export interface MoveGuestHouseholdResult {
  guest: Guest;
  sourceHousehold: Household;
  targetHousehold: Household;
}

export interface ImportGuestRow {
  line?: number;
  householdId?: string;
  householdName: string;
  firstName: string;
  lastName: string;
  email?: string;
  phone?: string;
  ageGroup: 'adult' | 'child';
  plusOneAllowed: boolean;
  tags: string[];
  notes?: string;
}

export interface ImportDuplicateWarning {
  line: number;
  kind: 'within_file_name' | 'existing_guest_name' | 'same_household_duplicate' | 'shared_email';
  severity: 'conflict' | 'warning' | 'info';
  message: string;
}

export interface ImportPreviewResponse {
  previewId: string;
  expiresAt: string;
  snapshotFingerprint: string;
  fileName: string;
  summary: {
    totalRows: number;
    validRows: number;
    invalidRows: number;
    duplicateWarnings: number;
    newHouseholds: number;
    existingHouseholdsMatched: number;
  };
  valid: Array<{ line: number; row: ImportGuestRow; householdResolution: 'existing' | 'new' }>;
  invalid: Array<{ line: number; errors: string[] }>;
  duplicates: ImportDuplicateWarning[];
}

export interface ImportCommitRequest {
  fileName?: string;
  previewId?: string;
  expectedSnapshotFingerprint?: string;
  idempotencyKey?: string;
  rows: ImportGuestRow[];
  totalRows?: number;
  skippedRows?: number;
  failedRows?: number;
  allowSameNameDuplicates?: boolean;
}

export interface ImportHistoryEntry {
  id: string;
  fileName: string;
  status: 'pending' | 'completed' | 'failed';
  totalRows: number;
  guestsCreated: number;
  householdsCreated: number;
  householdsReused: number;
  skippedRows: number;
  failedRows: number;
  actorName: string;
  requestId?: string | null;
  createdAt: string;
  completedAt?: string | null;
}

export interface ImportResult {
  importId?: string;
  idempotentReplay?: boolean;
  householdsCreated: number;
  householdsReused?: number;
  guestsCreated: number;
  skippedRows?: number;
  failedRows?: number;
  totalRows?: number;
  completedAt?: string;
}

export type ExportReportKey =
  | 'guests'
  | 'households'
  | 'invitations'
  | 'pending'
  | 'rsvps'
  | 'attending'
  | 'plus_ones'
  | 'meals'
  | 'dietary'
  | 'seating'
  | 'tables'
  | 'table_catering'
  | 'songs'
  | 'dj_playlist'
  | 'messages'
  | 'summary';

export interface ExportCatalogItem {
  key: ExportReportKey;
  title: string;
  description: string;
  sheetName: string;
  sensitive: boolean;
  includeInWorkbook: boolean;
  columns: string[];
  authorized: boolean;
}

export interface ExportJsonPayload {
  reportKey: ExportReportKey;
  title: string;
  sheetName: string;
  filename: string;
  headers: string[];
  rows: Array<Array<string | number | boolean | null>>;
  rowCount: number;
  generatedAt: string;
  timeZone: string;
  consistency: 'bounded_read';
}

/** One guest in a manual "Add guest" request. */
export interface NewGuestInput {
  firstName: string;
  lastName: string;
  email?: string;
  phone?: string;
  ageGroup: 'adult' | 'child';
  notes?: string;
  /** Usually `pending`. Set it when the guest has already replied by phone, email or in person. */
  rsvpStatus: GuestRsvpStatus;
  /** Only stored when `rsvpStatus` is `attending`. */
  mealOptionId?: string;
  dietaryRestrictions?: string;
  /** Guest-level dietary / allergy notes stored regardless of RSVP status. */
  dietaryNotes?: string;
}

export interface CreateGuestsRequest {
  /** Add to an existing invitation group, or create a new one (which gets its own invitation link). */
  household: { kind: 'existing'; householdId: string } | { kind: 'new'; name: string; salutation?: string; tags?: string[] };
  plusOneAllowed: boolean;
  guests: NewGuestInput[];
  /** Set after the admin has seen the duplicate warning and chosen to continue. */
  allowDuplicates?: boolean;
}

export interface CreateGuestsResult {
  household: Household;
  guests: Guest[];
}

/** Admin edit of one guest's reply (e.g. the guest phoned the couple). */
export interface GuestResponseUpdate {
  rsvpStatus?: GuestRsvpStatus;
  /** `null` clears the meal. Only valid for attending guests. */
  mealOptionId?: string | null;
  dietaryRestrictions?: string;
}

export interface GuestService {
  listGuestRows(): Promise<GuestRow[]>;
  listHouseholds(): Promise<Household[]>;
  createHousehold(input: CreateHouseholdInput): Promise<Household>;
  updateHousehold(householdId: string, input: UpdateHouseholdInput): Promise<Household>;
  moveGuestHousehold(guestId: string, input: MoveGuestHouseholdInput): Promise<MoveGuestHouseholdResult>;
  updateGuest(guestId: string, update: GuestUpdate): Promise<Guest>;
  archiveGuest(guestId: string): Promise<void>;
  restoreGuest(guestId: string): Promise<void>;
  setPlusOneAllowed(householdId: string, allowed: boolean): Promise<Household>;
  /** Rows must already be validated client-side; the server validates again. */
  importGuests(rows: ImportGuestRow[]): Promise<ImportResult>;
  /** Phase 6D: Authoritative server-side import preview (zero guest mutations). */
  previewGuestImport?(input: { fileName: string; rows?: ImportGuestRow[]; csvText?: string }): Promise<ImportPreviewResponse>;
  /** Phase 6D: Transactional idempotent guest import commit. */
  commitGuestImport?(input: ImportCommitRequest): Promise<ImportResult>;
  /** Phase 6D: Bounded non-sensitive guest import history. */
  listImportHistory?(limit?: number): Promise<ImportHistoryEntry[]>;
  /** Phase 6D: Download official backend-aligned CSV import template. */
  downloadImportTemplate?(): Promise<string>;
  /**
   * Manually add one or more guests to a new or existing invitation group.
   * Throws `CONFLICT` (with `fieldErrors` keyed `guest.<index>`) when a guest
   * looks like an existing record, unless `allowDuplicates` is set.
   */
  createGuests(request: CreateGuestsRequest): Promise<CreateGuestsResult>;
  /** Change one guest's RSVP status, meal or dietary note on the household's RSVP. */
  updateGuestResponse(guestId: string, update: GuestResponseUpdate): Promise<GuestRow>;
}

export interface MealOptionInput {
  label: string;
  description: string;
  category: MealCategory;
  childrenOnly?: boolean;
}

export interface MealOptionWithUsage extends MealOption {
  /** Guests (attending members and plus-ones) whose RSVP currently uses this option. */
  selections: number;
}

export interface MealService {
  /** Every option in display order, including deactivated ones. */
  listMealOptions(): Promise<MealOptionWithUsage[]>;
  createMealOption(input: MealOptionInput): Promise<MealOption>;
  updateMealOption(id: string, input: Partial<MealOptionInput> & { active?: boolean; expectedVersion?: number }): Promise<MealOption>;
  /** `ids` is the full list of option ids in the new order. */
  reorderMealOptions(ids: string[]): Promise<MealOption[]>;
  /**
   * Delete an option. Throws `CONFLICT` if guests have chosen it, unless
   * `reassignTo` is given: another option id, or `null` to clear their choice
   * (they then show under "Missing selections").
   */
  deleteMealOption(id: string, options?: { reassignTo?: string | null }): Promise<void>;
}

export interface DashboardService {
  getOverview(): Promise<DashboardOverview>;
  getHistory(householdId: string): Promise<AuditEvent[]>;
  listSongRequests(options?: { includeArchived?: boolean }): Promise<SongRequest[]>;
  moderateSongRequest?(
    songId: string,
    input: { moderationStatus?: SongModerationStatus; archived?: boolean; expectedVersion?: number },
  ): Promise<SongRequest>;
  deleteSongRequest?(songId: string, options?: { expectedVersion?: number }): Promise<void>;
  listMessages(options?: { includeArchived?: boolean }): Promise<GuestMessage[]>;
  updateMessageState?(
    messageId: string,
    input: { read?: boolean; archived?: boolean; expectedVersion?: number },
  ): Promise<GuestMessage>;
  deleteMessage?(messageId: string, options?: { expectedVersion?: number }): Promise<void>;
  getMealSummary(): Promise<MealSummary>;
  /** Phase 6D: Authorized role-filtered export catalog. */
  listExportCatalog?(): Promise<ExportCatalogItem[]>;
  /** Phase 6D: Server-generated formula-safe CSV download with audit trail. */
  downloadReportCsv?(reportKey: ExportReportKey): Promise<{ filename: string; text: string; rowCount: number }>;
  /** Phase 6D: Server-authorized structured JSON rows for XLSX workbook generation. */
  fetchReportJson?(reportKey: ExportReportKey): Promise<ExportJsonPayload>;
  /** Phase 6D: Permission-filtered planning activity feed. */
  listActivity?(options?: { limit?: number; category?: string }): Promise<AuditEvent[]>;
}

export interface SeatingService {
  listTables(): Promise<Table[]>;
  listAssignments(): Promise<SeatAssignment[]>;
  createTable(input: Omit<Table, 'id'>): Promise<Table>;
  updateTable(tableId: string, input: Partial<Omit<Table, 'id'>> & { expectedVersion?: number }): Promise<Table>;
  deleteTable(tableId: string, options?: { expectedVersion?: number }): Promise<void>;
  /** `tableId: null` unassigns. */
  assignGuest(guestId: string, tableId: string | null): Promise<SeatAssignment[]>;
  /** Phase 6B: full authoritative seating plan with server statistics & table catering. */
  getSeatingPlan?(): Promise<SeatingPlan>;
  /** Phase 6B: atomic multi-guest / household table assignment. */
  bulkAssign?(guestIds: string[], tableId: string): Promise<SeatAssignment[]>;
  /** Phase 6B: authoritative table-level catering summary. */
  getTableCatering?(tableId: string): Promise<TableCateringSummary>;
}

export interface ReminderFilter {
  audience: 'all' | 'pending' | 'attending' | 'not_opened';
  householdIds?: string[];
  groupTag?: string;
}

export interface EmailDeliveryConfig {
  providerMode: 'local_mailpit' | 'resend' | 'disabled';
  appEnv: 'local' | 'development' | 'production';
  deliveryConfigured: boolean;
  localCaptureOnly: boolean;
  fromAddress: string;
  fromName: string;
}

export interface EmailPreview {
  kind: ReminderKind;
  subject: string;
  body: string;
  htmlBody?: string;
  senderDisplayName?: string;
  fromAddress?: string;
  providerMode?: string;
  missingEmailCount?: number;
  suppressedCount?: number;
  recipients: Array<{ householdId: string; name: string; email: string }>;
}

export interface EmailSendOptions {
  scheduledFor?: string;
  announcementNote?: string;
  customSubject?: string;
  customBody?: string;
  idempotencyKey?: string;
}

export interface EmailTemplateSummary {
  id?: string;
  kind: ReminderKind | 'invitation_reminder' | 'rsvp_confirmation' | 'rsvp_update' | 'schedule_update' | 'venue_update' | 'thank_you' | 'owner_rsvp_alert';
  subjectTemplate: string;
  bodyTemplate: string;
  version: number;
  customized: boolean;
  updatedAt?: string;
}

export interface EmailSuppressionRecord {
  id: string;
  email: string;
  reason: string;
  active: boolean;
  createdAt: string;
  liftedAt?: string | null;
}

export interface EmailDispatchSummary {
  workerId: string;
  claimedCount: number;
  acceptedCount: number;
  cancelledCount: number;
  temporarilyFailedCount: number;
  permanentlyFailedCount: number;
  unknownOutcomeCount: number;
  providerMode: string;
}

export interface EmailService {
  previewReminder(
    kind: ReminderKind,
    filter: ReminderFilter,
    options?: Pick<EmailSendOptions, 'announcementNote' | 'customSubject' | 'customBody'>,
  ): Promise<EmailPreview>;
  sendReminder(kind: ReminderKind, filter: ReminderFilter, options?: EmailSendOptions): Promise<EmailRecord>;
  sendTest(
    kind: ReminderKind,
    toEmail: string,
    options?: Pick<EmailSendOptions, 'announcementNote' | 'customSubject' | 'customBody'>,
  ): Promise<EmailRecord>;
  listHistory(): Promise<EmailRecord[]>;
  isDeliveryConfigured(): boolean;
  getConfig?(): Promise<EmailDeliveryConfig>;
  cancelCommunication?(targetId: string): Promise<{ cancelledCount: number }>;
  retryDelivery?(deliveryId: string): Promise<{ deliveryId: string; status: string }>;
  dispatchDue?(batchSize?: number): Promise<EmailDispatchSummary>;
  listTemplates?(): Promise<EmailTemplateSummary[]>;
  updateTemplate?(
    kind: string,
    input: { subjectTemplate: string; bodyTemplate: string },
  ): Promise<EmailTemplateSummary>;
  listSuppressions?(): Promise<EmailSuppressionRecord[]>;
  liftSuppression?(email: string): Promise<{ lifted: boolean }>;
}

export interface SignInCredentials {
  email: string;
  password: string;
}

export interface AuthService {
  getSession(): Promise<Session | null>;
  /**
   * Production server-side sign-in (Cloudflare Worker BFF → Supabase Auth + TOTP MFA).
   */
  signIn(credentials: SignInCredentials): Promise<Session>;
  /**
   * DEMO ONLY: create a local session for the chosen role. No credentials are
   * checked and nothing is protected. Omitted in production/API service builds.
   */
  signInDemo?: (role: Role) => Promise<Session>;
  signOut(): Promise<void>;
  listTeam(): Promise<User[]>;
  updateTeamMemberRole(userId: string, role: Role): Promise<User>;

  // Phase 3B real MFA, account activation, password recovery & team management
  getMfaStatus?: () => Promise<MfaStatusResponse>;
  enrollMfa?: (friendlyName?: string) => Promise<MfaEnrollmentChallenge>;
  createMfaChallenge?: (factorId: string) => Promise<MfaChallengeInfo>;
  verifyMfa?: (input: { factorId: string; challengeId: string; code: string }) => Promise<Session>;
  cancelMfaFactor?: (factorId: string) => Promise<void>;
  requestMfaRecovery?: (reason: string) => Promise<MfaRecoveryTicket>;

  inspectInvitation?: (inviteToken: string) => Promise<InvitationPreview>;
  activateAccount?: (input: {
    inviteToken: string;
    tokenHash: string;
    fullName: string;
    password: string;
  }) => Promise<Session>;
  acceptExistingInvitation?: (inviteToken: string) => Promise<{
    weddingId: string;
    role: Role;
    memberships: WeddingMembershipSummary[];
  }>;
  requestPasswordRecovery?: (email: string) => Promise<{ message: string }>;
  confirmPasswordRecovery?: (input: { tokenHash: string; newPassword: string }) => Promise<{ message: string }>;

  listTeamOverview?: () => Promise<TeamOverview>;
  inviteTeamMember?: (input: { email: string; name: string; role: Exclude<Role, 'owner'> }) => Promise<TeamInvitationRecord>;
  resendTeamInvitation?: (invitationId: string) => Promise<TeamInvitationRecord>;
  revokeTeamInvitation?: (invitationId: string) => Promise<void>;
  removeTeamMember?: (userId: string) => Promise<void>;
  selectActiveWedding?: (weddingId: string) => Promise<void>;
}

export interface Services {
  weddingService: WeddingService;
  invitationService: InvitationService;
  rsvpService: RsvpService;
  guestService: GuestService;
  mealService: MealService;
  dashboardService: DashboardService;
  seatingService: SeatingService;
  emailService: EmailService;
  authService: AuthService;
}
