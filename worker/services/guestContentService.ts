import { roleHasPermission } from '../auth/authorization';
import type { AuthenticatedPrincipal } from '../auth/types';
import type { WorkerConfig } from '../config/env';
import { createRequestScopedSupabaseClient } from '../db/supabaseClient';
import { Errors } from '../errors/apiError';
import type { Logger } from '../logging/logger';
import type {
  ListMessagesQuery,
  ListSongsQuery,
  ModerateSongRequestInput,
  SongModerationStatusValue,
  UpdateGuestMessageStateInput,
} from '../schemas/guestContent';

/**
 * Phase 6C Real Song Request Management & Private Guest Messages Service.
 *
 * Security & Privacy Invariants:
 * - Strictly executes through the caller's request-scoped AAL2 RLS Supabase
 *   client (`authenticated`). ZERO `service_role` bypass.
 * - Private guest messages require AAL2 + `guests.manage` (`owner`, `partner`,
 *   `planner`) at BOTH the Worker BFF and PostgreSQL RLS layers. Day-of
 *   `coordinator` and read-only `viewer` roles are strictly denied.
 * - Song moderation (`pending` | `approved` | `rejected` | `archived`) requires
 *   AAL2 + `rsvps.manage` (`owner`, `partner`, `planner`, `coordinator`);
 *   permanent song deletion requires AAL2 + `guests.manage`.
 * - Neither song nor message responses ever expose guest emails, phone numbers,
 *   dietary restrictions, or invitation credentials.
 * - Private guest message bodies are NEVER written to logs or `audit_logs`.
 */

export interface SongRequestView {
  readonly id: string;
  readonly householdId: string;
  readonly requestedBy: string;
  readonly title: string;
  readonly artist: string;
  readonly moderationStatus: SongModerationStatusValue;
  readonly moderatedAt?: string | null;
  readonly archivedAt?: string | null;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface GroupedSongView {
  readonly key: string;
  readonly title: string;
  readonly artist: string;
  readonly votes: number;
  readonly requestedBy: string[];
  readonly latest: string;
  readonly approvedVotes: number;
  readonly pendingVotes: number;
  readonly rejectedVotes: number;
  readonly requestIds: string[];
}

export interface ApprovedPlaylistEntryView {
  readonly key: string;
  readonly title: string;
  readonly artist: string;
  readonly votes: number;
}

export interface SongStatisticsView {
  readonly totalRequests: number;
  readonly uniqueSongs: number;
  readonly repeatedSongs: number;
  readonly approvedRequests: number;
  readonly approvedPlaylistCount: number;
  readonly pendingRequests: number;
  readonly rejectedRequests: number;
  readonly archivedRequests: number;
}

export interface SongsSummaryView {
  readonly songs: SongRequestView[];
  readonly groups: GroupedSongView[];
  readonly approvedPlaylist: ApprovedPlaylistEntryView[];
  readonly statistics: SongStatisticsView;
}

export interface GuestMessageView {
  readonly id: string;
  readonly householdId: string;
  readonly authorName: string;
  readonly body: string;
  readonly readAt?: string | null;
  readonly archivedAt?: string | null;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface MessageStatisticsView {
  readonly totalMessages: number;
  readonly readMessages: number;
  readonly unreadMessages: number;
  readonly archivedMessages: number;
}

export interface MessagesSummaryView {
  readonly messages: GuestMessageView[];
  readonly statistics: MessageStatisticsView;
}

/**
 * Unicode-aware song text normalization for grouping repeated requests while
 * preserving original guest-entered titles/artists and keeping distinct
 * versions/remixes separate.
 */
export function normalizeSongText(value: string): string {
  return value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

export function computeSongsSummary(rows: SongRequestView[]): SongsSummaryView {
  const activeRows = rows
    .filter((r) => !r.archivedAt)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  const archivedRequests = rows.length - activeRows.length;

  const groupMap = new Map<
    string,
    {
      key: string;
      title: string;
      artist: string;
      approvedTitle?: string;
      approvedArtist?: string;
      votes: number;
      requestedBy: string[];
      latest: string;
      approvedVotes: number;
      pendingVotes: number;
      rejectedVotes: number;
      requestIds: string[];
    }
  >();

  let approvedRequests = 0;
  let pendingRequests = 0;
  let rejectedRequests = 0;

  for (const r of activeRows) {
    if (r.moderationStatus === 'approved') approvedRequests += 1;
    else if (r.moderationStatus === 'rejected') rejectedRequests += 1;
    else pendingRequests += 1;

    const key = `${normalizeSongText(r.title)}|${normalizeSongText(r.artist)}`;
    const existing = groupMap.get(key);
    if (existing) {
      existing.votes += 1;
      existing.requestedBy.push(r.requestedBy);
      existing.requestIds.push(r.id);
      if (r.createdAt > existing.latest) existing.latest = r.createdAt;
      if (r.moderationStatus === 'approved') {
        existing.approvedVotes += 1;
        if (!existing.approvedTitle) {
          existing.approvedTitle = r.title;
          existing.approvedArtist = r.artist;
        }
      } else if (r.moderationStatus === 'rejected') existing.rejectedVotes += 1;
      else existing.pendingVotes += 1;
    } else {
      groupMap.set(key, {
        key,
        title: r.title,
        artist: r.artist,
        ...(r.moderationStatus === 'approved' ? { approvedTitle: r.title, approvedArtist: r.artist } : {}),
        votes: 1,
        requestedBy: [r.requestedBy],
        latest: r.createdAt,
        approvedVotes: r.moderationStatus === 'approved' ? 1 : 0,
        pendingVotes: r.moderationStatus === 'pending' ? 1 : 0,
        rejectedVotes: r.moderationStatus === 'rejected' ? 1 : 0,
        requestIds: [r.id],
      });
    }
  }

  const groups: GroupedSongView[] = [...groupMap.values()]
    .map(({ approvedTitle: _t, approvedArtist: _a, ...g }) => g)
    .sort((a, b) => b.votes - a.votes || a.title.localeCompare(b.title));

  // Operational DJ playlist contains ONLY approved active songs and strictly
  // minimal fields (title, artist, approved vote count — zero guest PII).
  const approvedPlaylist: ApprovedPlaylistEntryView[] = [...groupMap.values()]
    .filter((g) => g.approvedVotes > 0)
    .map((g) => ({
      key: g.key,
      title: g.approvedTitle ?? g.title,
      artist: g.approvedArtist ?? g.artist,
      votes: g.approvedVotes,
    }))
    .sort((a, b) => b.votes - a.votes || a.title.localeCompare(b.title));

  const repeatedSongs = groups.filter((g) => g.votes > 1).length;

  return {
    songs: rows,
    groups,
    approvedPlaylist,
    statistics: {
      totalRequests: activeRows.length,
      uniqueSongs: groups.length,
      repeatedSongs,
      approvedRequests,
      approvedPlaylistCount: approvedPlaylist.length,
      pendingRequests,
      rejectedRequests,
      archivedRequests,
    },
  };
}

export function computeMessagesSummary(rows: GuestMessageView[]): MessagesSummaryView {
  const activeRows = rows.filter((r) => !r.archivedAt);
  const archivedMessages = rows.length - activeRows.length;
  let readMessages = 0;
  let unreadMessages = 0;

  for (const m of activeRows) {
    if (m.readAt) readMessages += 1;
    else unreadMessages += 1;
  }

  return {
    messages: rows,
    statistics: {
      totalMessages: activeRows.length,
      readMessages,
      unreadMessages,
      archivedMessages,
    },
  };
}

function requireActiveWeddingAal2(principal: AuthenticatedPrincipal): string {
  if (principal.aal !== 'aal2') {
    throw Errors.forbidden('Authenticator-based multi-factor authentication (AAL2) is required.');
  }
  if (!principal.weddingId) {
    throw Errors.forbidden('You do not have an active wedding membership.');
  }
  return principal.weddingId;
}

function assertRsvpsManage(principal: AuthenticatedPrincipal): string {
  const weddingId = requireActiveWeddingAal2(principal);
  if (!roleHasPermission(principal.role, 'rsvps.manage')) {
    throw Errors.forbidden('Missing required permission: rsvps.manage.');
  }
  return weddingId;
}

function assertGuestsManage(principal: AuthenticatedPrincipal): string {
  const weddingId = requireActiveWeddingAal2(principal);
  if (!roleHasPermission(principal.role, 'guests.manage')) {
    throw Errors.forbidden('Missing required permission: guests.manage.');
  }
  return weddingId;
}

function mapPgError(error: { code?: string; message?: string }): never {
  const code = error.code ?? '';
  const msg = error.message ?? '';

  if (code === '42501') {
    throw Errors.forbidden('You do not have permission to perform this action.');
  }
  if (code === 'P0002') {
    throw Errors.notFound(msg || 'The requested item was not found.');
  }
  if (code === '40001') {
    throw Errors.conflict(
      msg || 'This record was updated concurrently. Refresh and try again.',
    );
  }
  if (code === '23514' || code === '22P02' || code === '23503') {
    throw Errors.validation(msg || 'Invalid request data.');
  }
  throw Errors.internal('Unable to complete this operation.');
}

function mapSongRow(row: {
  id: string;
  household_id: string;
  requested_by: string;
  title: string;
  artist: string;
  moderation_status: string;
  moderated_at: string | null;
  archived_at: string | null;
  version: number;
  created_at: string;
  updated_at: string;
}): SongRequestView {
  return {
    id: row.id,
    householdId: row.household_id,
    requestedBy: row.requested_by,
    title: row.title,
    artist: row.artist,
    moderationStatus: (row.moderation_status === 'approved' || row.moderation_status === 'rejected'
      ? row.moderation_status
      : 'pending') as SongModerationStatusValue,
    moderatedAt: row.moderated_at,
    archivedAt: row.archived_at,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapMessageRow(row: {
  id: string;
  household_id: string;
  author_name: string;
  body: string;
  read_at: string | null;
  archived_at: string | null;
  version: number;
  created_at: string;
  updated_at: string;
}): GuestMessageView {
  return {
    id: row.id,
    householdId: row.household_id,
    authorName: row.author_name,
    body: row.body,
    readAt: row.read_at,
    archivedAt: row.archived_at,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function listSongRequests(
  config: WorkerConfig,
  principal: AuthenticatedPrincipal,
  query: ListSongsQuery = {},
): Promise<SongRequestView[]> {
  const weddingId = requireActiveWeddingAal2(principal);
  const client = createRequestScopedSupabaseClient(config, principal.verifiedAccessToken);

  let req = client
    .from('song_requests')
    .select(
      'id, household_id, requested_by, title, artist, moderation_status, moderated_at, archived_at, version, created_at, updated_at',
    )
    .eq('wedding_id', weddingId)
    .order('created_at', { ascending: false })
    .limit(500);

  if (!query.includeArchived) {
    req = req.is('archived_at', null);
  }
  if (query.status && query.status !== 'all') {
    req = req.eq('moderation_status', query.status);
  }

  const { data, error } = await req;
  if (error) {
    throw Errors.forbidden('Unable to load song requests for this wedding.');
  }

  let rows = (data ?? []).map(mapSongRow);
  const qNorm = query.q ? normalizeSongText(query.q) : '';
  if (qNorm) {
    rows = rows.filter((r) =>
      normalizeSongText(`${r.title} ${r.artist} ${r.requestedBy}`).includes(qNorm),
    );
  }
  return rows;
}

export async function getSongsSummary(
  config: WorkerConfig,
  principal: AuthenticatedPrincipal,
  query: ListSongsQuery = {},
): Promise<SongsSummaryView> {
  const allRows = await listSongRequests(config, principal, { includeArchived: true });
  const computed = computeSongsSummary(allRows);

  let filtered = query.includeArchived ? allRows : allRows.filter((r) => !r.archivedAt);
  if (query.status && query.status !== 'all') {
    filtered = filtered.filter((r) => r.moderationStatus === query.status);
  }
  const qNorm = query.q ? normalizeSongText(query.q) : '';
  if (qNorm) {
    filtered = filtered.filter((r) =>
      normalizeSongText(`${r.title} ${r.artist} ${r.requestedBy}`).includes(qNorm),
    );
  }

  return {
    ...computed,
    songs: filtered,
  };
}

export async function moderateSongRequest(
  config: WorkerConfig,
  principal: AuthenticatedPrincipal,
  songId: string,
  input: ModerateSongRequestInput,
  requestId: string,
  logger: Logger,
): Promise<SongRequestView> {
  const weddingId = assertRsvpsManage(principal);
  const client = createRequestScopedSupabaseClient(config, principal.verifiedAccessToken);

  const { data, error } = await client.rpc('moderate_song_request_atomic', {
    p_wedding_id: weddingId,
    p_song_id: songId,
    p_moderation_status: input.moderationStatus ?? undefined,
    p_archived: input.archived ?? undefined,
    p_expected_version: input.expectedVersion ?? undefined,
    p_actor_name: principal.fullName || principal.email,
    p_request_id: requestId,
  });

  if (error || !data) {
    mapPgError(error ?? { message: 'Failed to update song request.' });
  }

  const row = data as Record<string, unknown>;
  logger.info('song.moderated', {
    weddingId,
    songId,
    moderationStatus: String(row.moderationStatus ?? ''),
    archived: row.archivedAt !== null,
  });

  return {
    id: String(row.id),
    householdId: String(row.householdId),
    requestedBy: String(row.requestedBy),
    title: String(row.title),
    artist: String(row.artist ?? ''),
    moderationStatus: (row.moderationStatus === 'approved' || row.moderationStatus === 'rejected'
      ? row.moderationStatus
      : 'pending') as SongModerationStatusValue,
    moderatedAt: (row.moderatedAt as string | null) ?? null,
    archivedAt: (row.archivedAt as string | null) ?? null,
    version: Number(row.version ?? 1),
    createdAt: String(row.createdAt),
    updatedAt: String(row.updatedAt),
  };
}

export async function deleteSongRequest(
  config: WorkerConfig,
  principal: AuthenticatedPrincipal,
  songId: string,
  expectedVersion: number | undefined,
  requestId: string,
  logger: Logger,
): Promise<{ songId: string; deleted: boolean }> {
  const weddingId = assertGuestsManage(principal);
  const client = createRequestScopedSupabaseClient(config, principal.verifiedAccessToken);

  const { data, error } = await client.rpc('delete_song_request_atomic', {
    p_wedding_id: weddingId,
    p_song_id: songId,
    p_expected_version: expectedVersion ?? undefined,
    p_actor_name: principal.fullName || principal.email,
    p_request_id: requestId,
  });

  if (error || !data) {
    mapPgError(error ?? { message: 'Failed to delete song request.' });
  }

  logger.info('song.deleted', { weddingId, songId });
  return { songId, deleted: true };
}

export async function listGuestMessages(
  config: WorkerConfig,
  principal: AuthenticatedPrincipal,
  query: ListMessagesQuery = {},
): Promise<GuestMessageView[]> {
  const weddingId = assertGuestsManage(principal);
  const client = createRequestScopedSupabaseClient(config, principal.verifiedAccessToken);

  let req = client
    .from('guest_messages')
    .select(
      'id, household_id, author_name, body, read_at, archived_at, version, created_at, updated_at',
    )
    .eq('wedding_id', weddingId)
    .order('created_at', { ascending: false })
    .limit(500);

  if (!query.includeArchived) {
    req = req.is('archived_at', null);
  }
  if (query.readState === 'read') {
    req = req.not('read_at', 'is', null);
  } else if (query.readState === 'unread') {
    req = req.is('read_at', null);
  }

  const { data, error } = await req;
  if (error) {
    throw Errors.forbidden('Unable to load private guest messages for this wedding.');
  }

  let rows = (data ?? []).map(mapMessageRow);
  const q = query.q?.trim().toLowerCase() ?? '';
  if (q) {
    rows = rows.filter(
      (m) => m.body.toLowerCase().includes(q) || m.authorName.toLowerCase().includes(q),
    );
  }
  return rows;
}

export async function getMessagesSummary(
  config: WorkerConfig,
  principal: AuthenticatedPrincipal,
  query: ListMessagesQuery = {},
): Promise<MessagesSummaryView> {
  const allRows = await listGuestMessages(config, principal, { includeArchived: true });
  const computed = computeMessagesSummary(allRows);

  let filtered = query.includeArchived ? allRows : allRows.filter((m) => !m.archivedAt);
  if (query.readState === 'read') {
    filtered = filtered.filter((m) => Boolean(m.readAt));
  } else if (query.readState === 'unread') {
    filtered = filtered.filter((m) => !m.readAt);
  }
  const q = query.q?.trim().toLowerCase() ?? '';
  if (q) {
    filtered = filtered.filter(
      (m) => m.body.toLowerCase().includes(q) || m.authorName.toLowerCase().includes(q),
    );
  }

  return {
    ...computed,
    messages: filtered,
  };
}

export async function updateGuestMessageState(
  config: WorkerConfig,
  principal: AuthenticatedPrincipal,
  messageId: string,
  input: UpdateGuestMessageStateInput,
  requestId: string,
  logger: Logger,
): Promise<GuestMessageView> {
  const weddingId = assertGuestsManage(principal);
  const client = createRequestScopedSupabaseClient(config, principal.verifiedAccessToken);

  const { data, error } = await client.rpc('update_guest_message_state_atomic', {
    p_wedding_id: weddingId,
    p_message_id: messageId,
    p_read: input.read ?? undefined,
    p_archived: input.archived ?? undefined,
    p_expected_version: input.expectedVersion ?? undefined,
    p_actor_name: principal.fullName || principal.email,
    p_request_id: requestId,
  });

  if (error || !data) {
    mapPgError(error ?? { message: 'Failed to update guest message state.' });
  }

  const row = data as Record<string, unknown>;
  // Never log private message body content!
  logger.info('message.state_updated', {
    weddingId,
    messageId,
    read: row.readAt !== null,
    archived: row.archivedAt !== null,
  });

  return {
    id: String(row.id),
    householdId: String(row.householdId),
    authorName: String(row.authorName),
    body: String(row.body),
    readAt: (row.readAt as string | null) ?? null,
    archivedAt: (row.archivedAt as string | null) ?? null,
    version: Number(row.version ?? 1),
    createdAt: String(row.createdAt),
    updatedAt: String(row.updatedAt),
  };
}

export async function deleteGuestMessage(
  config: WorkerConfig,
  principal: AuthenticatedPrincipal,
  messageId: string,
  expectedVersion: number | undefined,
  requestId: string,
  logger: Logger,
): Promise<{ messageId: string; deleted: boolean }> {
  const weddingId = assertGuestsManage(principal);
  const client = createRequestScopedSupabaseClient(config, principal.verifiedAccessToken);

  const { data, error } = await client.rpc('delete_guest_message_atomic', {
    p_wedding_id: weddingId,
    p_message_id: messageId,
    p_expected_version: expectedVersion ?? undefined,
    p_actor_name: principal.fullName || principal.email,
    p_request_id: requestId,
  });

  if (error || !data) {
    mapPgError(error ?? { message: 'Failed to delete guest message.' });
  }

  logger.info('message.deleted', { weddingId, messageId });
  return { messageId, deleted: true };
}
