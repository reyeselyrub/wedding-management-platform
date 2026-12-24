import { beforeEach, describe, expect, it, vi } from 'vitest';
import { resetDemoDatabase } from '@/services/mock/db';
import { mockAuthService } from '@/services/mock/mockAuthService';
import { mockDashboardService } from '@/services/mock/mockDashboardService';
import { mockEmailService } from '@/services/mock/mockEmailService';
import { mockGuestService } from '@/services/mock/mockGuestService';
import { mockInvitationService } from '@/services/mock/mockInvitationService';
import { mockMealService } from '@/services/mock/mockMealService';
import { mockRsvpService } from '@/services/mock/mockRsvpService';
import { mockSeatingService } from '@/services/mock/mockSeatingService';
import { mockWeddingService } from '@/services/mock/mockWeddingService';
import * as network from '@/services/mock/network';

describe('Critical demo workflows (regression preservation)', () => {
  beforeEach(async () => {
    vi.spyOn(network, 'simulateRequest').mockResolvedValue(undefined);
    localStorage.clear();
    sessionStorage.clear();
    resetDemoDatabase();
    await mockAuthService.signOut();
  });

  it('imports demoRuntime.demo cleanly without circular initialization errors', async () => {
    const demoRuntime = await import('@/components/demo/demoRuntime.demo');
    expect(demoRuntime.isDemoRuntime).toBe(true);
    expect(typeof demoRuntime.DemoControls).toBe('function');
    expect(demoRuntime.DemoLogin).toBeTruthy();
  });

  it('resolves valid, expired, revoked and unknown invitation tokens accurately', async () => {
    const ctx = await mockInvitationService.resolveToken('demo-sophia');
    expect(ctx.household.salutation).toBe('Sophia & Daniel');
    expect(ctx.members).toHaveLength(2);
    expect(ctx.rsvpOpen).toBe(true);

    await expect(mockInvitationService.resolveToken('demo-expired')).rejects.toMatchObject({ code: 'EXPIRED' });
    await expect(mockInvitationService.resolveToken('demo-revoked')).rejects.toMatchObject({ code: 'REVOKED' });
    await expect(mockInvitationService.resolveToken('unknown-token-xyz')).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('submits and updates a household RSVP with plus-one, meals, song and message', async () => {
    const marcus = await mockInvitationService.resolveToken('demo-marcus');
    expect(marcus.household.plusOneAllowed).toBe(true);

    const submitted = await mockRsvpService.submitRsvp('demo-marcus', {
      responses: [{ guestId: marcus.members[0]!.guestId, attending: true, mealOptionId: 'meal-chicken', dietaryRestrictions: 'No peanuts' }],
      plusOne: { fullName: 'Elena Vance', mealOptionId: 'meal-vegetarian', dietaryRestrictions: 'Vegetarian' },
      song: { title: 'Signed, Sealed, Delivered', artist: 'Stevie Wonder' },
      message: 'Cannot wait to celebrate!',
      confirmed: true,
    });
    expect(submitted.revision).toBe(1);
    expect(submitted.plusOne?.guestId).toBeTruthy();

    const updated = await mockRsvpService.submitRsvp('demo-marcus', {
      responses: [{ guestId: marcus.members[0]!.guestId, attending: true, mealOptionId: 'meal-beef' }],
      plusOne: null,
      song: null,
      message: 'Coming solo now!',
      confirmed: true,
    });
    expect(updated.revision).toBe(2);
    expect(updated.plusOne).toBeNull();
  });

  it('enforces role permissions and protects confirmed plus-ones, meals, seating and team rules', async () => {
    // Unauthenticated dashboard read fails
    await expect(mockDashboardService.getOverview()).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });

    // Viewer can read overview but cannot mutate guests, seating, website or comms
    await mockAuthService.signInDemo('viewer');
    const overview = await mockDashboardService.getOverview();
    expect(overview.stats.householdsInvited).toBeGreaterThan(15);
    await expect(mockSeatingService.createTable({ name: 'Willow', capacity: 8, shape: 'round' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(mockEmailService.sendReminder('rsvp_deadline', { audience: 'pending' })).rejects.toMatchObject({ code: 'FORBIDDEN' });

    // Owner can manage guests, meals, seating, website, simulated emails and team roles
    await mockAuthService.signInDemo('owner');

    // Duplicate detection + override
    await expect(
      mockGuestService.createGuests({
        household: { kind: 'new', name: 'Duplicate Test' },
        plusOneAllowed: false,
        guests: [{ firstName: 'Sophia', lastName: 'Bennett', ageGroup: 'adult', rsvpStatus: 'pending' }],
      }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });

    const created = await mockGuestService.createGuests({
      household: { kind: 'new', name: 'Moretti Family' },
      plusOneAllowed: true,
      guests: [{ firstName: 'Luca', lastName: 'Moretti', email: 'luca.moretti@example.com', ageGroup: 'adult', rsvpStatus: 'attending', mealOptionId: 'meal-beef' }],
    });
    expect(created.guests).toHaveLength(1);

    // Plus-one conflict on confirmed plus-one (Nakamura has Aiko Tanaka confirmed)
    await expect(mockGuestService.setPlusOneAllowed('hh-nakamura', false)).rejects.toMatchObject({ code: 'CONFLICT' });

    // Meal option deactivate + delete with reassignment
    const newMeal = await mockMealService.createMealOption({ label: 'Sea bass', description: 'Fennel & citrus', category: 'fish' });
    await mockMealService.updateMealOption(newMeal.id, { active: false });
    await mockMealService.deleteMealOption(newMeal.id);

    // Seating rejects declined guest (Harriet Lindqvist declined)
    await expect(mockSeatingService.assignGuest('guest-lindqvist-1', 'table-fig')).rejects.toMatchObject({ code: 'CONFLICT' });
    const seats = await mockSeatingService.assignGuest(created.guests[0]!.id, 'table-fig');
    expect(seats.some((s) => s.guestId === created.guests[0]!.id && s.tableId === 'table-fig')).toBe(true);

    // Simulated email workflow
    expect(mockEmailService.isDeliveryConfigured()).toBe(false);
    const emailRec = await mockEmailService.sendReminder('rsvp_deadline', { audience: 'pending' });
    expect(emailRec.status).toBe('simulated');
    expect(emailRec.recipientCount).toBeGreaterThan(0);

    // Team management safety: cannot change own role
    const team = await mockAuthService.listTeam();
    const owner = team.find((u) => u.role === 'owner')!;
    await expect(mockAuthService.updateTeamMemberRole(owner.id, 'viewer')).rejects.toMatchObject({ code: 'CONFLICT' });

    // Website update persists
    const currentWedding = await mockWeddingService.getWedding();
    const { id: _id, ...editable } = currentWedding;
    editable.hero.statement = 'Updated statement for test.';
    const savedWedding = await mockWeddingService.updateWedding(editable);
    expect(savedWedding.hero.statement).toBe('Updated statement for test.');
  });
});
