import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveAppConfig } from '@/config/app.config';
import { guessMapping, validateRows } from '@/dashboard/import/importLogic';
import { buildSeed } from '@/data/demo/buildSeed';
import { getDb, resetDemoDatabase } from '@/services/mock/db';
import { mockAuthService } from '@/services/mock/mockAuthService';
import { mockDashboardService } from '@/services/mock/mockDashboardService';
import { mockEmailService } from '@/services/mock/mockEmailService';
import { mockGuestService } from '@/services/mock/mockGuestService';
import { mockInvitationService } from '@/services/mock/mockInvitationService';
import { mockRsvpService } from '@/services/mock/mockRsvpService';
import { mockSeatingService } from '@/services/mock/mockSeatingService';
import * as network from '@/services/mock/network';
import { clearDemoSession, readDemoSession } from '@/services/mock/session';
import { clock } from '@/utils/clock';
import { parseCsv, toCsv } from '@/utils/csv';

describe('Phase 8 — Complete Portfolio Demo, Cross-Module Consistency, Fixtures & Mode Isolation', () => {
  beforeEach(async () => {
    vi.spyOn(network, 'simulateRequest').mockResolvedValue(undefined);
    localStorage.clear();
    sessionStorage.clear();
    clock.setOverride(null);
    resetDemoDatabase();
    clearDemoSession();
    await mockAuthService.signOut();
  });

  it('enforces explicit demo vs production startup configuration and ignores browser demo bypass attempts', () => {
    const demoCfg = resolveAppConfig({
      MODE: 'demo',
      PROD: false,
      VITE_APP_MODE: 'demo',
      VITE_DATA_SOURCE: 'mock',
      VITE_DEMO_MODE: 'true',
    });
    expect(demoCfg.mode).toBe('demo');
    expect(demoCfg.dataSource).toBe('mock');
    expect(demoCfg.demoMode).toBe(true);
    expect(demoCfg.configError).toBeNull();

    // Production refuses demo/mock flags even if someone supplies them
    const prodWithDemoFlags = resolveAppConfig({
      MODE: 'production',
      PROD: true,
      VITE_APP_MODE: 'demo',
      VITE_DATA_SOURCE: 'mock',
      VITE_DEMO_MODE: 'true',
      VITE_API_BASE_URL: 'https://api.wedding.example.com/api/v1',
    });
    expect(prodWithDemoFlags.demoMode).toBe(false);
    expect(prodWithDemoFlags.dataSource).toBe('api');
    expect(prodWithDemoFlags.configError).toBeTruthy();

    // Valid production API configuration stays strictly isolated from demo mode
    const validProd = resolveAppConfig({
      MODE: 'production',
      PROD: true,
      VITE_APP_MODE: 'production',
      VITE_DATA_SOURCE: 'api',
      VITE_DEMO_MODE: 'false',
      VITE_API_BASE_URL: 'https://api.wedding.example.com/api/v1',
    });
    expect(validProd.mode).toBe('production');
    expect(validProd.dataSource).toBe('api');
    expect(validProd.demoMode).toBe(false);
    expect(validProd.configError).toBeNull();
  });

  it('ships an internally consistent fictional seed covering every required wedding state', async () => {
    const seed = buildSeed();
    expect(seed.wedding.couple.partnerOne.firstName).toBe('Alexander');
    expect(seed.wedding.couple.partnerTwo.firstName).toBe('Isabelle');

    // Every seeded guest & user email strictly uses reserved example.com / example.invalid domains
    for (const g of seed.guests) {
      if (g.email) {
        expect(g.email).toMatch(/@(example\.com|example\.invalid)$/i);
      }
    }
    for (const u of seed.users) {
      expect(u.email).toMatch(/@example\.com$/i);
    }

    // Covers approved & pending songs, read & unread messages, and simulated communications
    expect(seed.songRequests.some((s) => s.moderationStatus === 'approved')).toBe(true);
    expect(seed.songRequests.some((s) => !s.moderationStatus || s.moderationStatus === 'pending')).toBe(true);
    expect(seed.messages.some((m) => Boolean(m.readAt))).toBe(true);
    expect(seed.messages.some((m) => !m.readAt)).toBe(true);
    expect(seed.emails.length).toBeGreaterThanOrEqual(2);
    expect(seed.emails.every((e) => e.status === 'simulated')).toBe(true);

    // Overview analytics strictly match actual underlying records (excluding synthetic error demo tokens)
    await mockAuthService.signInDemo!('owner');
    const overview = await mockDashboardService.getOverview();
    const realInvitations = seed.invitations.filter((i) => !i.id.startsWith('inv-demo-'));
    expect(overview.analytics?.invitations.generated).toBe(realInvitations.length);
    expect(overview.analytics?.invitations.eligibleHouseholds).toBe(seed.households.length);
    expect(overview.stats.householdsInvited).toBe(seed.households.length);
    expect(overview.stats.householdsResponded).toBe(seed.rsvps.length);
    expect(overview.analytics?.songsAndMessages.approvedSongs).toBeGreaterThanOrEqual(2);
    expect(overview.analytics?.songsAndMessages.unreadMessageCount).toBeGreaterThan(0);
  });

  it('maintains cross-module consistency across guests, RSVPs, meals, seating auto-unseat, songs, messages, and simulated comms', async () => {
    await mockAuthService.signInDemo!('owner');
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    const beforeOverview = await mockDashboardService.getOverview();
    const beforeMeals = await mockDashboardService.getMealSummary();
    const beforeChicken = beforeMeals.byOption.find((m) => m.optionId === 'meal-chicken')?.count ?? 0;

    // 1. Add household + guest -> updates household & invited counts
    const created = await mockGuestService.createGuests({
      household: { kind: 'new', name: 'Verdi Family', tags: ['friends'] },
      plusOneAllowed: false,
      guests: [
        {
          firstName: 'Matteo',
          lastName: 'Verdi',
          email: 'matteo.verdi@example.com',
          ageGroup: 'adult',
          rsvpStatus: 'pending',
        },
      ],
    });
    const guestId = created.guests[0]!.id;
    const afterAddOverview = await mockDashboardService.getOverview();
    expect(afterAddOverview.stats.householdsInvited).toBe(beforeOverview.stats.householdsInvited + 1);
    expect(afterAddOverview.stats.invited).toBe(beforeOverview.stats.invited + 1);

    // 2. Submit RSVP via generated invitation token -> updates attendance, meal catering, songs & messages
    const invRow = (await mockInvitationService.listInvitations()).find((r) => r.household.id === created.household.id)!;
    await mockRsvpService.submitRsvp(invRow.invitation.token, {
      responses: [{ guestId, attending: true, mealOptionId: 'meal-chicken', dietaryRestrictions: 'No shellfish' }],
      plusOne: null,
      song: { title: 'Volare', artist: 'Domenico Modugno' },
      message: 'So excited for Tuscany!',
      confirmed: true,
    });

    const afterRsvpOverview = await mockDashboardService.getOverview();
    const afterRsvpMeals = await mockDashboardService.getMealSummary();
    expect(afterRsvpOverview.stats.attending).toBe(beforeOverview.stats.attending + 1);
    expect(afterRsvpMeals.byOption.find((m) => m.optionId === 'meal-chicken')?.count).toBe(beforeChicken + 1);

    const songs = await mockDashboardService.listSongRequests();
    const addedSong = songs.find((s) => s.title === 'Volare')!;
    expect(addedSong).toBeTruthy();
    await mockDashboardService.moderateSongRequest!(addedSong.id, { moderationStatus: 'approved' });

    const messages = await mockDashboardService.listMessages();
    const addedMsg = messages.find((m) => m.body === 'So excited for Tuscany!')!;
    expect(addedMsg.readAt).toBeFalsy();
    await mockDashboardService.updateMessageState!(addedMsg.id, { read: true });
    const updatedMsg = (await mockDashboardService.listMessages()).find((m) => m.id === addedMsg.id)!;
    expect(updatedMsg.readAt).toBeTruthy();

    // 3. Assign guest to seating table, then decline RSVP -> automatically removes seat & updates catering!
    const tables = await mockSeatingService.listTables();
    const targetTable = tables[0]!;
    await mockSeatingService.assignGuest(guestId, targetTable.id);
    expect((await mockSeatingService.listAssignments()).some((s) => s.guestId === guestId)).toBe(true);

    await mockGuestService.updateGuestResponse(guestId, { rsvpStatus: 'declined' });
    expect((await mockSeatingService.listAssignments()).some((s) => s.guestId === guestId)).toBe(false);
    const afterDeclineMeals = await mockDashboardService.getMealSummary();
    expect(afterDeclineMeals.byOption.find((m) => m.optionId === 'meal-chicken')?.count).toBe(beforeChicken);

    // 4. Simulated communications emit zero network requests and record status='simulated'
    const simPreview = await mockEmailService.previewReminder('announcement', { audience: 'all' });
    expect(simPreview.recipients.length).toBeGreaterThan(0);
    const simRecord = await mockEmailService.sendReminder('announcement', { audience: 'all' });
    expect(simRecord.status).toBe('simulated');
    expect(fetchSpy).not.toHaveBeenCalled();

    fetchSpy.mockRestore();
  });

  it('validates and imports the shipped fictional sample CSV fixtures with formula-injection protection', async () => {
    await mockAuthService.signInDemo!('owner');

    const validCsv = readFileSync(join(process.cwd(), 'docs', 'samples', 'sample-guests-valid.csv'), 'utf8');
    const [validHeaders, ...validRows] = parseCsv(validCsv);
    const validMapping = guessMapping(validHeaders!);
    const existingGuests = (await mockGuestService.listGuestRows()).map((r) => r.guest);
    const validChecked = validateRows({ fileName: 'sample-guests-valid.csv', headers: validHeaders!, rows: validRows }, validMapping, existingGuests);

    expect(validChecked.invalid).toHaveLength(0);
    expect(validChecked.valid).toHaveLength(6);

    const importRes = await mockGuestService.importGuests(validChecked.valid.map((v) => v.row));
    expect(importRes.householdsCreated).toBe(3);
    expect(importRes.guestsCreated).toBe(6);

    // Exported CSV contains imported fictional guests & preserves formula neutralization
    const rowsAfter = await mockGuestService.listGuestRows();
    expect(rowsAfter.some((r) => r.guest.firstName === 'Clementine' && r.guest.lastName === 'Ashworth')).toBe(true);
    const exported = toCsv(
      ['First', 'Last', 'Notes'],
      [['Clementine', 'Ashworth', '=1+1']],
    );
    expect(exported).toContain("'=1+1");

    // Validation fixture intentionally triggers invalid email, missing name, formula cell & duplicate detection
    const testCsv = readFileSync(join(process.cwd(), 'docs', 'samples', 'sample-guests-validation-test.csv'), 'utf8');
    const [testHeaders, ...testRows] = parseCsv(testCsv);
    const testMapping = guessMapping(testHeaders!);
    const testChecked = validateRows({ fileName: 'sample-guests-validation-test.csv', headers: testHeaders!, rows: testRows }, testMapping, existingGuests);
    expect(testChecked.invalid.length).toBe(3); // invalid email, missing first name, formula-leading household
    expect(testChecked.duplicates.length).toBeGreaterThanOrEqual(1); // Eliza Vance existing duplicate
  });

  it('fully restores clean seed state and clears demo session on demo reset', async () => {
    await mockAuthService.signInDemo!('owner');
    expect(readDemoSession()?.user.role).toBe('owner');

    await mockGuestService.createGuests({
      household: { kind: 'new', name: 'Temporary Reset Household' },
      plusOneAllowed: false,
      guests: [{ firstName: 'Temp', lastName: 'Guest', ageGroup: 'adult', rsvpStatus: 'pending' }],
    });
    expect(getDb().households.some((h) => h.name === 'Temporary Reset Household')).toBe(true);

    resetDemoDatabase();
    clearDemoSession();

    expect(readDemoSession()).toBeNull();
    expect(getDb().households.some((h) => h.name === 'Temporary Reset Household')).toBe(false);
    expect(getDb().households.length).toBe(buildSeed().households.length);
  });
});
