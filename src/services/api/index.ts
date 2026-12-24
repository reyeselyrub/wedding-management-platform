import { appConfig } from '@/config/app.config';
import type {
  AuditEvent,
  DashboardOverview,
  EditableWeddingContent,
  EmailRecord,
  Guest,
  GuestMessage,
  GuestRow,
  Household,
  Invitation,
  InvitationContext,
  InvitationPreview,
  InvitationRow,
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
import type {
  BulkCreateInvitationsResult,
  CreateGuestsRequest,
  CreateGuestsResult,
  CreateHouseholdInput,
  EmailDeliveryConfig,
  EmailDispatchSummary,
  EmailPreview,
  EmailSendOptions,
  EmailSuppressionRecord,
  EmailTemplateSummary,
  ExportCatalogItem,
  ExportJsonPayload,
  ExportReportKey,
  GuestInvitationVerificationResult,
  GuestResponseUpdate,
  GuestSessionState,
  GuestUpdate,
  ImportCommitRequest,
  ImportGuestRow,
  ImportHistoryEntry,
  ImportPreviewResponse,
  ImportResult,
  MealOptionInput,
  MealOptionWithUsage,
  MoveGuestHouseholdInput,
  MoveGuestHouseholdResult,
  ReminderFilter,
  RetrievedInvitationLink,
  Services,
  SignInCredentials,
  UpdateHouseholdInput,
} from '../contracts';
import { isServiceError, ServiceError } from '../errors';
import {
  clearCsrfToken,
  clearGuestCsrfToken,
  getGuestCsrfToken,
  http,
  httpText,
  setCsrfToken,
  setGuestCsrfToken,
} from './httpClient';

/**
 * Production / Development HTTP API service composition.
 *
 * Security invariants (Phase 2A):
 * - ZERO imports from `services/mock`, `data/demo`, or `wedding.config.ts`.
 * - Failed API requests NEVER fall back to mock or fictional data.
 * - Unconfigured environments fail closed with `NOT_CONFIGURED`.
 * - Demo authentication is permanently disabled (`FORBIDDEN`).
 * - Server authentication fails securely until Phase 2C connects the Worker BFF.
 */

function assertApiReady(): void {
  if (appConfig.configError || !appConfig.apiBaseUrl) {
    throw new ServiceError(
      'NOT_CONFIGURED',
      appConfig.configError ?? 'The backend API is not configured for this environment.',
    );
  }
}

async function apiRequest<T>(path: string, init?: RequestInit): Promise<T> {
  assertApiReady();
  return http<T>(path, init);
}

interface ApiAuthSessionResponse {
  authenticated?: boolean;
  status?: 'mfa_required' | 'authenticated';
  mfaRequired?: boolean;
  aal?: 'aal1' | 'aal2';
  user?: {
    id: string;
    name: string;
    email: string;
    role?: Role;
    status?: 'active' | 'invited';
  };
  activeWeddingId?: string | null;
  memberships?: WeddingMembershipSummary[];
  permissions?: Session['permissions'];
  issuedAt?: string;
  expiresAt?: string;
  csrfToken?: string | null;
  // Backward-compatible wrapper shape tested in Phase 2A
  session?: Session | null;
}

function toVerifiedServerSession(res: ApiAuthSessionResponse | null | undefined): Session | null {
  if (!res) return null;
  // Reject any spoofed demo session returned by a server endpoint.
  if (res.session && res.session.kind !== 'server') return null;
  if (res.session && res.session.kind === 'server') {
    setCsrfToken(res.csrfToken ?? null);
    return res.session;
  }
  if (!res.authenticated || !res.user?.id || !res.user.email || !res.aal) {
    return null;
  }

  setCsrfToken(res.csrfToken ?? null);
  const mfaRequired = res.mfaRequired === true || res.aal !== 'aal2';

  return {
    kind: 'server',
    aal: res.aal,
    mfaRequired,
    activeWeddingId: res.activeWeddingId ?? null,
    memberships: mfaRequired ? [] : (res.memberships ?? []),
    user: {
      id: res.user.id,
      name: res.user.name,
      email: res.user.email,
      role: res.user.role ?? 'viewer',
      status: res.user.status ?? 'active',
    },
    permissions: mfaRequired ? [] : (res.permissions ?? []),
    issuedAt: res.issuedAt ?? '',
    expiresAt: res.expiresAt ?? '',
  };
}

async function ensurePreLoginCsrf(): Promise<void> {
  const csrfRes = await http<{ csrfToken: string }>('/auth/csrf');
  if (!csrfRes?.csrfToken) {
    throw new ServiceError('NETWORK', 'Unable to initialize secure request. Please try again.');
  }
  setCsrfToken(csrfRes.csrfToken);
}

export const services: Services = {
  weddingService: {
    getWedding(): Promise<Wedding> {
      return apiRequest<Wedding>('/wedding');
    },
    updateWedding(content: EditableWeddingContent): Promise<Wedding> {
      return apiRequest<Wedding>('/wedding', { method: 'PUT', body: JSON.stringify(content) });
    },
  },

  invitationService: {
    async verifyGuestInvitation(token: string): Promise<GuestInvitationVerificationResult> {
      const res = await apiRequest<{
        invitation: InvitationContext;
        wedding: Wedding;
        guestCsrfToken?: string;
        sessionExpiresAt?: string;
      }>('/guest/invitations/verify', {
        method: 'POST',
        body: JSON.stringify({ token }),
      });
      if (res.guestCsrfToken) {
        setGuestCsrfToken(res.guestCsrfToken);
      }
      return {
        invitation: res.invitation,
        wedding: res.wedding,
        sessionExpiresAt: res.sessionExpiresAt,
      };
    },
    async getActiveGuestSession(): Promise<GuestSessionState> {
      const res = await apiRequest<GuestSessionState & { guestCsrfToken?: string }>('/guest/session');
      if (res.active && res.guestCsrfToken) {
        setGuestCsrfToken(res.guestCsrfToken);
      } else if (!res.active) {
        clearGuestCsrfToken();
      }
      return {
        active: res.active,
        invitation: res.invitation,
        wedding: res.wedding,
        sessionExpiresAt: res.sessionExpiresAt,
      };
    },
    async resolveToken(token: string): Promise<InvitationContext> {
      const res = await this.verifyGuestInvitation!(token);
      return res.invitation;
    },
    async markGuestOpened(): Promise<void> {
      const guestCsrf = getGuestCsrfToken();
      if (!guestCsrf) return;
      await apiRequest<void>('/guest/invitations/opened', {
        method: 'POST',
        headers: { 'X-Guest-CSRF-Token': guestCsrf },
      });
    },
    async markOpened(_token: string): Promise<void> {
      await this.markGuestOpened?.();
    },
    async logoutGuestSession(): Promise<void> {
      try {
        await apiRequest<void>('/guest/session/logout', { method: 'POST' });
      } finally {
        clearGuestCsrfToken();
      }
    },
    listInvitations(options?: { includeInactive?: boolean }): Promise<InvitationRow[]> {
      const qs = options?.includeInactive ? '?includeInactive=true' : '';
      return apiRequest<InvitationRow[]>(`/invitations${qs}`);
    },
    async createInvitation(input: { householdId: string; expiresAt?: string }): Promise<Invitation> {
      const res = await apiRequest<{ invitation: Invitation }>('/invitations', {
        method: 'POST',
        body: JSON.stringify(input),
      });
      return res.invitation;
    },
    bulkCreateInvitations(input: { householdIds: string[]; expiresAt?: string }): Promise<BulkCreateInvitationsResult> {
      return apiRequest<BulkCreateInvitationsResult>('/invitations/bulk', {
        method: 'POST',
        body: JSON.stringify(input),
      });
    },
    retrieveInvitationLink(invitationId: string): Promise<RetrievedInvitationLink> {
      return apiRequest<RetrievedInvitationLink>(`/invitations/${encodeURIComponent(invitationId)}/link`, {
        method: 'POST',
      });
    },
    async revokeInvitation(invitationId: string, reason?: string): Promise<void> {
      await apiRequest<void>(`/invitations/${encodeURIComponent(invitationId)}/revoke`, {
        method: 'POST',
        body: JSON.stringify(reason ? { reason } : {}),
      });
    },
    rotateInvitation(
      invitationId: string,
      options?: { reason?: string; expiresAt?: string },
    ): Promise<{ previousInvitationId: string; invitation: Invitation }> {
      return apiRequest<{ previousInvitationId: string; invitation: Invitation }>(
        `/invitations/${encodeURIComponent(invitationId)}/rotate`,
        {
          method: 'POST',
          body: JSON.stringify(options ?? {}),
        },
      );
    },
    getInvitationHistory(invitationId: string): Promise<AuditEvent[]> {
      return apiRequest<AuditEvent[]>(`/invitations/${encodeURIComponent(invitationId)}/history`);
    },
    resendInvitation(invitationId: string): Promise<AuditEvent> {
      return apiRequest<AuditEvent>(`/invitations/${encodeURIComponent(invitationId)}/resend`, { method: 'POST' });
    },
    invitationUrl(token: string): string {
      return `${window.location.origin}/invite/${encodeURIComponent(token)}`;
    },
  },

  rsvpService: {
    async submitRsvp(_token: string | null, submission: RsvpSubmission): Promise<RSVP> {
      let guestCsrf = getGuestCsrfToken();
      if (!guestCsrf) {
        const sessionRes = await apiRequest<GuestSessionState & { guestCsrfToken?: string }>('/guest/session');
        if (sessionRes.active && sessionRes.guestCsrfToken) {
          setGuestCsrfToken(sessionRes.guestCsrfToken);
          guestCsrf = sessionRes.guestCsrfToken;
        }
      }
      const headers: Record<string, string> = {};
      if (guestCsrf) {
        headers['X-Guest-CSRF-Token'] = guestCsrf;
      }
      if (submission.idempotencyKey) {
        headers['Idempotency-Key'] = submission.idempotencyKey;
      }
      const { idempotencyKey: _idem, ...payload } = submission;
      const res = await apiRequest<RSVP & { invitation?: InvitationContext }>('/guest/rsvp', {
        method: 'PUT',
        headers,
        body: JSON.stringify(payload),
      });
      return {
        id: res.id,
        invitationId: res.invitationId,
        householdId: res.householdId,
        ...(res.eventId ? { eventId: res.eventId } : {}),
        responses: res.responses,
        plusOne: res.plusOne,
        song: res.song,
        message: res.message,
        submittedAt: res.submittedAt,
        updatedAt: res.updatedAt,
        revision: res.revision,
        ...(res.source ? { source: res.source } : {}),
      };
    },
    listRsvps(): Promise<RSVP[]> {
      return apiRequest<RSVP[]>('/rsvps');
    },
  },

  guestService: {
    listGuestRows(): Promise<GuestRow[]> {
      return apiRequest<GuestRow[]>('/guests');
    },
    listHouseholds(): Promise<Household[]> {
      return apiRequest<Household[]>('/households');
    },
    createHousehold(input: CreateHouseholdInput): Promise<Household> {
      return apiRequest<Household>('/households', {
        method: 'POST',
        body: JSON.stringify(input),
      });
    },
    updateHousehold(householdId: string, input: UpdateHouseholdInput): Promise<Household> {
      return apiRequest<Household>(`/households/${encodeURIComponent(householdId)}`, {
        method: 'PATCH',
        body: JSON.stringify(input),
      });
    },
    moveGuestHousehold(guestId: string, input: MoveGuestHouseholdInput): Promise<MoveGuestHouseholdResult> {
      return apiRequest<MoveGuestHouseholdResult>(`/guests/${encodeURIComponent(guestId)}/household`, {
        method: 'POST',
        body: JSON.stringify(input),
      });
    },
    updateGuest(guestId: string, update: GuestUpdate): Promise<Guest> {
      return apiRequest<Guest>(`/guests/${encodeURIComponent(guestId)}`, {
        method: 'PATCH',
        body: JSON.stringify(update),
      });
    },
    archiveGuest(guestId: string): Promise<void> {
      return apiRequest<void>(`/guests/${encodeURIComponent(guestId)}/archive`, { method: 'POST' });
    },
    restoreGuest(guestId: string): Promise<void> {
      return apiRequest<void>(`/guests/${encodeURIComponent(guestId)}/restore`, { method: 'POST' });
    },
    setPlusOneAllowed(householdId: string, allowed: boolean): Promise<Household> {
      return apiRequest<Household>(`/households/${encodeURIComponent(householdId)}/plus-one`, {
        method: 'PUT',
        body: JSON.stringify({ allowed }),
      });
    },
    importGuests(rows: ImportGuestRow[]): Promise<ImportResult> {
      return apiRequest<ImportResult>('/guests/import', { method: 'POST', body: JSON.stringify({ rows }) });
    },
    previewGuestImport(input: { fileName: string; rows?: ImportGuestRow[]; csvText?: string }): Promise<ImportPreviewResponse> {
      return apiRequest<ImportPreviewResponse>('/guests/import/preview', {
        method: 'POST',
        body: JSON.stringify(input),
      });
    },
    commitGuestImport(input: ImportCommitRequest): Promise<ImportResult> {
      const headers: Record<string, string> = {};
      if (input.idempotencyKey) {
        headers['Idempotency-Key'] = input.idempotencyKey;
      }
      return apiRequest<ImportResult>('/guests/import/commit', {
        method: 'POST',
        headers,
        body: JSON.stringify(input),
      });
    },
    listImportHistory(limit = 20): Promise<ImportHistoryEntry[]> {
      return apiRequest<ImportHistoryEntry[]>(`/guests/imports?limit=${encodeURIComponent(String(limit))}`);
    },
    async downloadImportTemplate(): Promise<string> {
      assertApiReady();
      const { text } = await httpText('/guests/import/template', { headers: { Accept: 'text/csv' } });
      return text;
    },
    createGuests(request: CreateGuestsRequest): Promise<CreateGuestsResult> {
      return apiRequest<CreateGuestsResult>('/guests', { method: 'POST', body: JSON.stringify(request) });
    },
    updateGuestResponse(guestId: string, update: GuestResponseUpdate): Promise<GuestRow> {
      return apiRequest<GuestRow>(`/guests/${encodeURIComponent(guestId)}/response`, {
        method: 'PATCH',
        body: JSON.stringify(update),
      });
    },
  },

  mealService: {
    listMealOptions(): Promise<MealOptionWithUsage[]> {
      return apiRequest<MealOptionWithUsage[]>('/meal-options');
    },
    createMealOption(input: MealOptionInput): Promise<MealOption> {
      return apiRequest<MealOption>('/meal-options', { method: 'POST', body: JSON.stringify(input) });
    },
    updateMealOption(id: string, input: Partial<MealOptionInput> & { active?: boolean; expectedVersion?: number }): Promise<MealOption> {
      return apiRequest<MealOption>(`/meal-options/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify(input),
      });
    },
    reorderMealOptions(ids: string[]): Promise<MealOption[]> {
      return apiRequest<MealOption[]>('/meal-options/order', { method: 'PUT', body: JSON.stringify({ ids }) });
    },
    deleteMealOption(id: string, options?: { reassignTo?: string | null }): Promise<void> {
      const qs =
        options && 'reassignTo' in options
          ? `?reassignTo=${encodeURIComponent(options.reassignTo === null ? 'none' : (options.reassignTo ?? 'none'))}`
          : '';
      return apiRequest<void>(`/meal-options/${encodeURIComponent(id)}${qs}`, { method: 'DELETE' });
    },
  },

  dashboardService: {
    getOverview(): Promise<DashboardOverview> {
      return apiRequest<DashboardOverview>('/dashboard/overview');
    },
    getHistory(householdId: string): Promise<AuditEvent[]> {
      return apiRequest<AuditEvent[]>(`/households/${encodeURIComponent(householdId)}/history`);
    },
    listSongRequests(options?: { includeArchived?: boolean }): Promise<SongRequest[]> {
      const qs = options?.includeArchived ? '?includeArchived=true' : '';
      return apiRequest<SongRequest[]>(`/songs${qs}`);
    },
    moderateSongRequest(
      songId: string,
      input: { moderationStatus?: SongModerationStatus; archived?: boolean; expectedVersion?: number },
    ): Promise<SongRequest> {
      return apiRequest<SongRequest>(`/songs/${encodeURIComponent(songId)}`, {
        method: 'PATCH',
        body: JSON.stringify(input),
      });
    },
    deleteSongRequest(songId: string, options?: { expectedVersion?: number }): Promise<void> {
      const qs = options?.expectedVersion ? `?expectedVersion=${encodeURIComponent(String(options.expectedVersion))}` : '';
      return apiRequest<void>(`/songs/${encodeURIComponent(songId)}${qs}`, { method: 'DELETE' });
    },
    listMessages(options?: { includeArchived?: boolean }): Promise<GuestMessage[]> {
      const qs = options?.includeArchived ? '?includeArchived=true' : '';
      return apiRequest<GuestMessage[]>(`/messages${qs}`);
    },
    updateMessageState(
      messageId: string,
      input: { read?: boolean; archived?: boolean; expectedVersion?: number },
    ): Promise<GuestMessage> {
      return apiRequest<GuestMessage>(`/messages/${encodeURIComponent(messageId)}`, {
        method: 'PATCH',
        body: JSON.stringify(input),
      });
    },
    deleteMessage(messageId: string, options?: { expectedVersion?: number }): Promise<void> {
      const qs = options?.expectedVersion ? `?expectedVersion=${encodeURIComponent(String(options.expectedVersion))}` : '';
      return apiRequest<void>(`/messages/${encodeURIComponent(messageId)}${qs}`, { method: 'DELETE' });
    },
    getMealSummary(): Promise<MealSummary> {
      return apiRequest<MealSummary>('/meals/summary');
    },
    async listExportCatalog(): Promise<ExportCatalogItem[]> {
      const res = await apiRequest<{ reports: ExportCatalogItem[] }>('/exports/catalog');
      return res.reports;
    },
    async downloadReportCsv(reportKey: ExportReportKey): Promise<{ filename: string; text: string; rowCount: number }> {
      assertApiReady();
      const { text, headers } = await httpText(`/exports/${encodeURIComponent(reportKey)}?format=csv`, {
        headers: { Accept: 'text/csv' },
      });
      const disp = headers.get('content-disposition') ?? '';
      const match = /filename="([^"]+)"/.exec(disp);
      const filename = match?.[1] ?? `${reportKey}.csv`;
      const rowCount = Number(headers.get('x-export-row-count') ?? 0);
      return { filename, text, rowCount };
    },
    fetchReportJson(reportKey: ExportReportKey): Promise<ExportJsonPayload> {
      return apiRequest<ExportJsonPayload>(`/exports/${encodeURIComponent(reportKey)}?format=json`);
    },
    listActivity(options?: { limit?: number; category?: string }): Promise<AuditEvent[]> {
      const params = new URLSearchParams();
      if (options?.limit) params.set('limit', String(options.limit));
      if (options?.category) params.set('category', options.category);
      const qs = params.toString() ? `?${params.toString()}` : '';
      return apiRequest<AuditEvent[]>(`/dashboard/activity${qs}`);
    },
  },

  seatingService: {
    listTables(): Promise<Table[]> {
      return apiRequest<Table[]>('/tables');
    },
    listAssignments(): Promise<SeatAssignment[]> {
      return apiRequest<SeatAssignment[]>('/seats');
    },
    createTable(input: Omit<Table, 'id'>): Promise<Table> {
      return apiRequest<Table>('/tables', { method: 'POST', body: JSON.stringify(input) });
    },
    updateTable(tableId: string, input: Partial<Omit<Table, 'id'>> & { expectedVersion?: number }): Promise<Table> {
      return apiRequest<Table>(`/tables/${encodeURIComponent(tableId)}`, {
        method: 'PATCH',
        body: JSON.stringify(input),
      });
    },
    deleteTable(tableId: string, options?: { expectedVersion?: number }): Promise<void> {
      const qs = options?.expectedVersion ? `?expectedVersion=${encodeURIComponent(String(options.expectedVersion))}` : '';
      return apiRequest<void>(`/tables/${encodeURIComponent(tableId)}${qs}`, { method: 'DELETE' });
    },
    assignGuest(guestId: string, tableId: string | null): Promise<SeatAssignment[]> {
      return apiRequest<SeatAssignment[]>(`/seats/${encodeURIComponent(guestId)}`, {
        method: 'PUT',
        body: JSON.stringify({ tableId }),
      });
    },
    getSeatingPlan(): Promise<SeatingPlan> {
      return apiRequest<SeatingPlan>('/seating/plan');
    },
    async bulkAssign(guestIds: string[], tableId: string): Promise<SeatAssignment[]> {
      const res = await apiRequest<{ assignments: SeatAssignment[] }>('/seats/bulk', {
        method: 'POST',
        body: JSON.stringify({ guestIds, tableId }),
      });
      return res.assignments;
    },
    getTableCatering(tableId: string): Promise<TableCateringSummary> {
      return apiRequest<TableCateringSummary>(`/tables/${encodeURIComponent(tableId)}/catering`);
    },
  },

  emailService: {
    getConfig(): Promise<EmailDeliveryConfig> {
      return apiRequest<EmailDeliveryConfig>('/emails/config');
    },
    previewReminder(
      kind: ReminderKind,
      filter: ReminderFilter,
      options?: Pick<EmailSendOptions, 'announcementNote' | 'customSubject' | 'customBody'>,
    ): Promise<EmailPreview> {
      return apiRequest<EmailPreview>('/emails/preview', {
        method: 'POST',
        body: JSON.stringify({
          kind,
          filter,
          ...(options?.announcementNote?.trim() ? { announcementNote: options.announcementNote.trim() } : {}),
          ...(options?.customSubject?.trim() ? { customSubject: options.customSubject.trim() } : {}),
          ...(options?.customBody?.trim() ? { customBody: options.customBody.trim() } : {}),
        }),
      });
    },
    async sendReminder(kind: ReminderKind, filter: ReminderFilter, options?: EmailSendOptions): Promise<EmailRecord> {
      const headers: Record<string, string> = {};
      if (options?.idempotencyKey) {
        headers['Idempotency-Key'] = options.idempotencyKey;
      }
      const res = await apiRequest<{ batch: EmailRecord }>('/emails/send', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          kind,
          filter,
          ...(options?.scheduledFor ? { scheduledFor: options.scheduledFor } : {}),
          ...(options?.announcementNote?.trim() ? { announcementNote: options.announcementNote.trim() } : {}),
          ...(options?.customSubject?.trim() ? { customSubject: options.customSubject.trim() } : {}),
          ...(options?.customBody?.trim() ? { customBody: options.customBody.trim() } : {}),
        }),
      });
      return res.batch;
    },
    async sendTest(
      kind: ReminderKind,
      toEmail: string,
      options?: Pick<EmailSendOptions, 'announcementNote' | 'customSubject' | 'customBody'>,
    ): Promise<EmailRecord> {
      const res = await apiRequest<{ batch: EmailRecord }>('/emails/test', {
        method: 'POST',
        body: JSON.stringify({
          kind,
          toEmail: toEmail.trim(),
          ...(options?.announcementNote?.trim() ? { announcementNote: options.announcementNote.trim() } : {}),
          ...(options?.customSubject?.trim() ? { customSubject: options.customSubject.trim() } : {}),
          ...(options?.customBody?.trim() ? { customBody: options.customBody.trim() } : {}),
        }),
      });
      return res.batch;
    },
    listHistory(): Promise<EmailRecord[]> {
      return apiRequest<EmailRecord[]>('/emails');
    },
    cancelCommunication(targetId: string): Promise<{ cancelledCount: number }> {
      return apiRequest<{ cancelledCount: number }>(`/emails/${encodeURIComponent(targetId)}/cancel`, {
        method: 'POST',
      });
    },
    retryDelivery(deliveryId: string): Promise<{ deliveryId: string; status: string }> {
      return apiRequest<{ deliveryId: string; status: string }>(`/emails/${encodeURIComponent(deliveryId)}/retry`, {
        method: 'POST',
      });
    },
    dispatchDue(batchSize = 20): Promise<EmailDispatchSummary> {
      return apiRequest<EmailDispatchSummary>('/emails/dispatch', {
        method: 'POST',
        body: JSON.stringify({ batchSize }),
      });
    },
    listTemplates(): Promise<EmailTemplateSummary[]> {
      return apiRequest<EmailTemplateSummary[]>('/emails/templates');
    },
    updateTemplate(
      kind: string,
      input: { subjectTemplate: string; bodyTemplate: string },
    ): Promise<EmailTemplateSummary> {
      return apiRequest<EmailTemplateSummary>(`/emails/templates/${encodeURIComponent(kind)}`, {
        method: 'PUT',
        body: JSON.stringify(input),
      });
    },
    listSuppressions(): Promise<EmailSuppressionRecord[]> {
      return apiRequest<EmailSuppressionRecord[]>('/emails/suppressions');
    },
    liftSuppression(email: string): Promise<{ lifted: boolean }> {
      return apiRequest<{ lifted: boolean }>('/emails/suppressions/lift', {
        method: 'POST',
        body: JSON.stringify({ email: email.trim() }),
      });
    },
    isDeliveryConfigured(): boolean {
      // Fail-closed synchronous default; authoritative provider readiness is
      // queried live from `GET /api/v1/emails/config`.
      return false;
    },
  },

  authService: {
    async getSession(): Promise<Session | null> {
      if (appConfig.configError || !appConfig.apiBaseUrl) return null;
      try {
        const res = await http<ApiAuthSessionResponse>('/auth/session');
        return toVerifiedServerSession(res);
      } catch (err) {
        clearCsrfToken();
        if (isServiceError(err) && err.code === 'UNAUTHENTICATED') return null;
        // Fail closed on unreachable or misconfigured auth backend — never fall back to mock session.
        return null;
      }
    },

    async signIn(credentials: SignInCredentials): Promise<Session> {
      assertApiReady();
      // 1. Obtain pre-login signed CSRF cookie + token in memory (never stored in browser storage).
      const csrfRes = await http<{ csrfToken: string }>('/auth/csrf');
      if (!csrfRes?.csrfToken) {
        throw new ServiceError('NETWORK', 'Unable to initialize secure sign-in. Please try again.');
      }
      setCsrfToken(csrfRes.csrfToken);

      try {
        const res = await http<ApiAuthSessionResponse>('/auth/login', {
          method: 'POST',
          body: JSON.stringify({
            email: credentials.email.trim(),
            password: credentials.password,
          }),
        });
        const session = toVerifiedServerSession(res);
        if (!session) {
          clearCsrfToken();
          throw new ServiceError('UNAUTHENTICATED', 'Unable to establish a verified session.');
        }
        return session;
      } catch (err) {
        clearCsrfToken();
        throw err;
      }
    },

    async signOut(): Promise<void> {
      if (appConfig.configError || !appConfig.apiBaseUrl) {
        clearCsrfToken();
        return;
      }
      try {
        await http<void>('/auth/logout', { method: 'POST' });
      } catch {
        /* local in-memory state is always cleared even if the server is unreachable */
      } finally {
        clearCsrfToken();
      }
    },

    async listTeam(): Promise<User[]> {
      const overview = await apiRequest<TeamOverview>('/team');
      return overview.members;
    },

    async updateTeamMemberRole(userId: string, role: Role): Promise<User> {
      const res = await apiRequest<{ member: User }>(`/team/members/${encodeURIComponent(userId)}/role`, {
        method: 'PATCH',
        body: JSON.stringify({ role }),
      });
      return res.member;
    },

    getMfaStatus(): Promise<MfaStatusResponse> {
      return apiRequest<MfaStatusResponse>('/auth/mfa/factors');
    },

    enrollMfa(friendlyName?: string): Promise<MfaEnrollmentChallenge> {
      return apiRequest<MfaEnrollmentChallenge>('/auth/mfa/enroll', {
        method: 'POST',
        body: JSON.stringify(friendlyName ? { friendlyName } : {}),
      });
    },

    createMfaChallenge(factorId: string): Promise<MfaChallengeInfo> {
      return apiRequest<MfaChallengeInfo>('/auth/mfa/challenge', {
        method: 'POST',
        body: JSON.stringify({ factorId }),
      });
    },

    async verifyMfa(input: { factorId: string; challengeId: string; code: string }): Promise<Session> {
      const res = await apiRequest<ApiAuthSessionResponse>('/auth/mfa/verify', {
        method: 'POST',
        body: JSON.stringify(input),
      });
      const session = toVerifiedServerSession(res);
      if (!session || session.aal !== 'aal2') {
        throw new ServiceError('FORBIDDEN', 'Multi-factor verification did not elevate your session.');
      }
      return session;
    },

    async cancelMfaFactor(factorId: string): Promise<void> {
      await apiRequest<void>(`/auth/mfa/factors/${encodeURIComponent(factorId)}`, {
        method: 'DELETE',
      });
    },

    requestMfaRecovery(reason: string): Promise<MfaRecoveryTicket> {
      return apiRequest<MfaRecoveryTicket>('/auth/mfa/recovery/request', {
        method: 'POST',
        body: JSON.stringify({ reason }),
      });
    },

    inspectInvitation(inviteToken: string): Promise<InvitationPreview> {
      return apiRequest<InvitationPreview>('/auth/invitations/inspect', {
        method: 'POST',
        body: JSON.stringify({ inviteToken }),
      });
    },

    async activateAccount(input: {
      inviteToken: string;
      tokenHash: string;
      fullName: string;
      password: string;
    }): Promise<Session> {
      assertApiReady();
      await ensurePreLoginCsrf();
      try {
        const res = await http<ApiAuthSessionResponse>('/auth/activate', {
          method: 'POST',
          body: JSON.stringify({ ...input, accept: true }),
        });
        const session = toVerifiedServerSession(res);
        if (!session) {
          clearCsrfToken();
          throw new ServiceError('UNAUTHENTICATED', 'Unable to activate account.');
        }
        return session;
      } catch (err) {
        clearCsrfToken();
        throw err;
      }
    },

    acceptExistingInvitation(inviteToken: string): Promise<{
      weddingId: string;
      role: Role;
      memberships: WeddingMembershipSummary[];
    }> {
      return apiRequest('/auth/invitations/accept', {
        method: 'POST',
        body: JSON.stringify({ inviteToken, accept: true }),
      });
    },

    async requestPasswordRecovery(email: string): Promise<{ message: string }> {
      assertApiReady();
      await ensurePreLoginCsrf();
      try {
        return await http<{ message: string }>('/auth/recovery/request', {
          method: 'POST',
          body: JSON.stringify({ email: email.trim() }),
        });
      } finally {
        clearCsrfToken();
      }
    },

    async confirmPasswordRecovery(input: { tokenHash: string; newPassword: string }): Promise<{ message: string }> {
      assertApiReady();
      await ensurePreLoginCsrf();
      try {
        return await http<{ message: string }>('/auth/recovery/confirm', {
          method: 'POST',
          body: JSON.stringify(input),
        });
      } finally {
        clearCsrfToken();
      }
    },

    listTeamOverview(): Promise<TeamOverview> {
      return apiRequest<TeamOverview>('/team');
    },

    async inviteTeamMember(input: {
      email: string;
      name: string;
      role: Exclude<Role, 'owner'>;
    }): Promise<TeamInvitationRecord> {
      const res = await apiRequest<{ invitation: TeamInvitationRecord }>('/team/invitations', {
        method: 'POST',
        body: JSON.stringify(input),
      });
      return res.invitation;
    },

    async resendTeamInvitation(invitationId: string): Promise<TeamInvitationRecord> {
      const res = await apiRequest<{ invitation: TeamInvitationRecord }>(
        `/team/invitations/${encodeURIComponent(invitationId)}/resend`,
        { method: 'POST' },
      );
      return res.invitation;
    },

    async revokeTeamInvitation(invitationId: string): Promise<void> {
      await apiRequest<void>(`/team/invitations/${encodeURIComponent(invitationId)}/revoke`, {
        method: 'POST',
      });
    },

    async removeTeamMember(userId: string): Promise<void> {
      await apiRequest<void>(`/team/members/${encodeURIComponent(userId)}`, {
        method: 'DELETE',
      });
    },

    async selectActiveWedding(weddingId: string): Promise<void> {
      await apiRequest<void>('/auth/active-wedding', {
        method: 'POST',
        body: JSON.stringify({ weddingId }),
      });
    },
  },
};
