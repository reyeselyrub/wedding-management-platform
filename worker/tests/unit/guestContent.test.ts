import { describe, expect, it } from 'vitest';
import {
  deleteContentQuerySchema,
  listMessagesQuerySchema,
  listSongsQuerySchema,
  moderateSongRequestSchema,
  updateGuestMessageStateSchema,
} from '../../schemas/guestContent';
import {
  computeMessagesSummary,
  computeSongsSummary,
  normalizeSongText,
  type GuestMessageView,
  type SongRequestView,
} from '../../services/guestContentService';

const HH_1 = '11111111-1111-4111-8111-111111111101';
const HH_2 = '11111111-1111-4111-8111-111111111102';
const HH_3 = '11111111-1111-4111-8111-111111111103';

describe('Phase 6C Song Request & Private Guest Message Schemas and Pure Aggregation (unit)', () => {
  it('validates moderateSongRequestSchema & updateGuestMessageStateSchema strictness and bounds', () => {
    expect(moderateSongRequestSchema.safeParse({ moderationStatus: 'approved', expectedVersion: 2 }).success).toBe(true);
    expect(moderateSongRequestSchema.safeParse({ archived: true }).success).toBe(true);
    expect(moderateSongRequestSchema.safeParse({}).success).toBe(false);
    expect(moderateSongRequestSchema.safeParse({ moderationStatus: 'featured' }).success).toBe(false);
    expect(moderateSongRequestSchema.safeParse({ moderationStatus: 'approved', unknown: 1 }).success).toBe(false);

    expect(updateGuestMessageStateSchema.safeParse({ read: true, expectedVersion: 1 }).success).toBe(true);
    expect(updateGuestMessageStateSchema.safeParse({ archived: false }).success).toBe(true);
    expect(updateGuestMessageStateSchema.safeParse({}).success).toBe(false);
    expect(updateGuestMessageStateSchema.safeParse({ read: true, body: 'tampered' }).success).toBe(false);

    expect(deleteContentQuerySchema.safeParse({ expectedVersion: '3' }).success).toBe(true);
    expect(deleteContentQuerySchema.safeParse({ expectedVersion: '0' }).success).toBe(false);
  });

  it('rejects control characters in list query filters while accepting multilingual text and emojis', () => {
    expect(listSongsQuerySchema.safeParse({ q: 'Volare 🎶', status: 'approved', includeArchived: 'false' }).success).toBe(true);
    expect(listSongsQuerySchema.safeParse({ q: 'bad\u0007query' }).success).toBe(false);
    expect(listMessagesQuerySchema.safeParse({ q: 'Auguri café 🥂', readState: 'unread' }).success).toBe(true);
    expect(listMessagesQuerySchema.safeParse({ q: 'x\u0000y' }).success).toBe(false);
  });

  it('normalizes Unicode/case/whitespace for grouping while preserving distinct versions/remixes separately', () => {
    expect(normalizeSongText('  Dancing   Queen!! ')).toBe('dancing queen');
    expect(normalizeSongText('DANCING QUEEN')).toBe('dancing queen');
    expect(normalizeSongText('Café del Mar')).toBe('café del mar');
    // Remixes remain distinct from original track
    expect(normalizeSongText('Volare (Club Remix)')).not.toBe(normalizeSongText('Volare'));
  });

  it('groups repeated song requests without deleting individual rows and excludes archived/unapproved songs from DJ playlist', () => {
    const songs: SongRequestView[] = [
      {
        id: 's1',
        householdId: HH_1,
        requestedBy: 'Elena Conti',
        title: 'Dancing Queen',
        artist: 'ABBA',
        moderationStatus: 'approved',
        moderatedAt: '2026-08-01T12:00:00Z',
        archivedAt: null,
        version: 2,
        createdAt: '2026-08-01T10:00:00Z',
        updatedAt: '2026-08-01T12:00:00Z',
      },
      {
        id: 's2',
        householdId: HH_2,
        requestedBy: 'Marco Rinaldi',
        title: '  dancing  queen ',
        artist: 'abba',
        moderationStatus: 'pending',
        moderatedAt: null,
        archivedAt: null,
        version: 1,
        createdAt: '2026-08-02T10:00:00Z',
        updatedAt: '2026-08-02T10:00:00Z',
      },
      {
        id: 's3',
        householdId: HH_3,
        requestedBy: 'Sofia Neri',
        title: 'Dancing Queen (Acoustic Remix)',
        artist: 'ABBA',
        moderationStatus: 'rejected',
        moderatedAt: '2026-08-02T14:00:00Z',
        archivedAt: null,
        version: 2,
        createdAt: '2026-08-02T11:00:00Z',
        updatedAt: '2026-08-02T14:00:00Z',
      },
      {
        id: 's4',
        householdId: HH_3,
        requestedBy: 'Archived Guest',
        title: 'Archived Song',
        artist: 'Hidden Artist',
        moderationStatus: 'approved',
        moderatedAt: '2026-08-01T12:00:00Z',
        archivedAt: '2026-08-03T00:00:00Z',
        version: 3,
        createdAt: '2026-08-01T09:00:00Z',
        updatedAt: '2026-08-03T00:00:00Z',
      },
    ];

    const summary = computeSongsSummary(songs);
    expect(summary.statistics.totalRequests).toBe(3); // excludes s4 archived
    expect(summary.statistics.uniqueSongs).toBe(2); // Dancing Queen + Acoustic Remix
    expect(summary.statistics.repeatedSongs).toBe(1);
    expect(summary.statistics.approvedRequests).toBe(1);
    expect(summary.statistics.pendingRequests).toBe(1);
    expect(summary.statistics.rejectedRequests).toBe(1);
    expect(summary.statistics.archivedRequests).toBe(1);

    const dq = summary.groups.find((g) => g.title === 'Dancing Queen')!;
    expect(dq.votes).toBe(2);
    expect(dq.requestIds).toEqual(['s1', 's2']);
    expect(dq.requestedBy).toEqual(['Elena Conti', 'Marco Rinaldi']);

    // Approved DJ playlist excludes rejected, pending-only, and archived rows — and omits guest names/PII
    expect(summary.approvedPlaylist).toEqual([
      { key: 'dancing queen|abba', title: 'Dancing Queen', artist: 'ABBA', votes: 1 },
    ]);
    expect(JSON.stringify(summary.approvedPlaylist)).not.toContain('Elena Conti');
    expect(JSON.stringify(summary.approvedPlaylist)).not.toContain('Archived Song');
  });

  it('computes accurate active read, unread, and archived guest message counts without counting archived notes as active', () => {
    const messages: GuestMessageView[] = [
      {
        id: 'm1',
        householdId: HH_1,
        authorName: 'Elena Conti',
        body: 'Auguri di cuore! 🥂',
        readAt: '2026-08-02T12:00:00Z',
        archivedAt: null,
        version: 2,
        createdAt: '2026-08-01T10:00:00Z',
        updatedAt: '2026-08-02T12:00:00Z',
      },
      {
        id: 'm2',
        householdId: HH_2,
        authorName: 'Marco Rinaldi',
        body: 'Cannot wait to celebrate!',
        readAt: null,
        archivedAt: null,
        version: 1,
        createdAt: '2026-08-02T10:00:00Z',
        updatedAt: '2026-08-02T10:00:00Z',
      },
      {
        id: 'm3',
        householdId: HH_3,
        authorName: 'Archived Note',
        body: 'Old archived message',
        readAt: null,
        archivedAt: '2026-08-03T00:00:00Z',
        version: 2,
        createdAt: '2026-08-01T08:00:00Z',
        updatedAt: '2026-08-03T00:00:00Z',
      },
    ];

    const summary = computeMessagesSummary(messages);
    expect(summary.statistics).toEqual({
      totalMessages: 2,
      readMessages: 1,
      unreadMessages: 1,
      archivedMessages: 1,
    });
  });
});
