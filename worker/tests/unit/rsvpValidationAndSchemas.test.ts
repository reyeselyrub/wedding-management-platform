import { describe, expect, it } from 'vitest';
import {
  adminUpdateGuestResponseSchema,
  guestSubmitRsvpSchema,
  idempotencyKeyHeaderSchema,
  listRsvpsQuerySchema,
} from '../../schemas/rsvp';
import { buildHouseholdRsvpMap } from '../../services/rsvpProjection';

const GUEST_A = '11111111-1111-4111-8111-111111111111';
const GUEST_B = '22222222-2222-4222-8222-222222222222';
const PLUS_ONE_ID = '33333333-3333-4333-8333-333333333333';
const MEAL_ID = '44444444-4444-4444-8444-444444444444';
const HH_ID = '55555555-5555-4555-8555-555555555555';
const INV_ID = '66666666-6666-4666-8666-666666666666';
const EVT_ID = '77777777-7777-4777-8777-777777777777';

describe('Phase 5 RSVP Zod Schemas & Projection (Unit)', () => {
  it('accepts a valid household RSVP submission with mixed attendance, plus-one, song & message', () => {
    const parsed = guestSubmitRsvpSchema.safeParse({
      responses: [
        { guestId: GUEST_A, attending: true, mealOptionId: MEAL_ID, dietaryRestrictions: 'Gluten free' },
        { guestId: GUEST_B, attending: false },
      ],
      plusOne: { fullName: '  Matteo   Conti ', mealOptionId: MEAL_ID, dietaryRestrictions: 'Nut allergy' },
      song: { title: 'Volare', artist: 'Domenico Modugno' },
      message: 'Cannot wait to celebrate!',
      confirmed: true,
      expectedRevision: 0,
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.plusOne?.fullName).toBe('Matteo Conti');
      expect(parsed.data.responses[0]?.mealOptionId).toBe(MEAL_ID);
    }
  });

  it('rejects unconfirmed submissions, unknown fields, control characters, invalid plus-one names, and oversized text', () => {
    expect(
      guestSubmitRsvpSchema.safeParse({
        responses: [{ guestId: GUEST_A, attending: true }],
        confirmed: false,
      }).success,
    ).toBe(false);

    expect(
      guestSubmitRsvpSchema.safeParse({
        responses: [{ guestId: GUEST_A, attending: true }],
        confirmed: true,
        weddingId: HH_ID, // forbidden extra key
      }).success,
    ).toBe(false);

    expect(
      guestSubmitRsvpSchema.safeParse({
        responses: [{ guestId: GUEST_A, attending: true, dietaryRestrictions: 'bad\u0000nullbyte' }],
        confirmed: true,
      }).success,
    ).toBe(false);

    expect(
      guestSubmitRsvpSchema.safeParse({
        responses: [{ guestId: GUEST_A, attending: true }],
        plusOne: { fullName: 'SingleNameOnly' },
        confirmed: true,
      }).success,
    ).toBe(false);

    expect(
      guestSubmitRsvpSchema.safeParse({
        responses: [{ guestId: GUEST_A, attending: true }],
        message: 'x'.repeat(1001),
        confirmed: true,
      }).success,
    ).toBe(false);

    expect(
      guestSubmitRsvpSchema.safeParse({
        responses: [{ guestId: GUEST_A, attending: true }],
        song: { title: '', artist: 'Artist Without Title' },
        confirmed: true,
      }).success,
    ).toBe(false);
  });

  it('validates Idempotency-Key header format strictly', () => {
    expect(idempotencyKeyHeaderSchema.safeParse('rsvp-12345678-abcd').success).toBe(true);
    expect(idempotencyKeyHeaderSchema.safeParse('short').success).toBe(false);
    expect(idempotencyKeyHeaderSchema.safeParse('has spaces\r\nheader-inject').success).toBe(false);
  });

  it('validates admin override payloads and query limits', () => {
    expect(adminUpdateGuestResponseSchema.safeParse({}).success).toBe(false);
    expect(
      adminUpdateGuestResponseSchema.safeParse({
        rsvpStatus: 'attending',
        mealOptionId: MEAL_ID,
        dietaryRestrictions: 'Vegan',
        expectedRevision: 2,
      }).success,
    ).toBe(true);
    expect(
      adminUpdateGuestResponseSchema.safeParse({
        rsvpStatus: 'maybe',
      }).success,
    ).toBe(false);
    expect(listRsvpsQuerySchema.safeParse({ limit: '500' }).success).toBe(false);
    expect(listRsvpsQuerySchema.safeParse({ status: 'attending', limit: '50' }).success).toBe(true);
  });

  it('projects normalized PostgreSQL rows into a household RSVP without double-counting archived guests', () => {
    const map = buildHouseholdRsvpMap({
      rsvps: [
        {
          id: 'r1',
          household_id: HH_ID,
          invitation_id: INV_ID,
          event_id: EVT_ID,
          guest_id: GUEST_A,
          status: 'attending',
          dietary_restrictions: 'Dairy free',
          revision: 2,
          submitted_at: '2026-11-01T10:00:00Z',
          updated_at: '2026-11-02T12:00:00Z',
          updated_by_actor: 'guest',
        },
        {
          id: 'r2',
          household_id: HH_ID,
          invitation_id: INV_ID,
          event_id: EVT_ID,
          guest_id: GUEST_B,
          status: 'declined',
          dietary_restrictions: null,
          revision: 2,
          submitted_at: '2026-11-01T10:00:00Z',
          updated_at: '2026-11-02T12:00:00Z',
          updated_by_actor: 'guest',
        },
        {
          id: 'r3',
          household_id: HH_ID,
          invitation_id: INV_ID,
          event_id: EVT_ID,
          guest_id: PLUS_ONE_ID,
          status: 'attending',
          dietary_restrictions: 'Nut free',
          revision: 2,
          submitted_at: '2026-11-02T12:00:00Z',
          updated_at: '2026-11-02T12:00:00Z',
          updated_by_actor: 'guest',
        },
      ],
      guests: [
        {
          id: GUEST_A,
          household_id: HH_ID,
          first_name: 'Clara',
          last_name: 'Rinaldi',
          is_primary: true,
          plus_one_of: null,
          archived_at: null,
          created_at: '2026-10-01T00:00:00Z',
        },
        {
          id: GUEST_B,
          household_id: HH_ID,
          first_name: 'Leo',
          last_name: 'Rinaldi',
          is_primary: false,
          plus_one_of: null,
          archived_at: null,
          created_at: '2026-10-01T00:01:00Z',
        },
        {
          id: PLUS_ONE_ID,
          household_id: HH_ID,
          first_name: 'Matteo',
          last_name: 'Conti',
          is_primary: false,
          plus_one_of: GUEST_A,
          archived_at: null,
          created_at: '2026-11-02T12:00:00Z',
        },
      ],
      mealSelections: [
        { rsvp_id: 'r1', guest_id: GUEST_A, meal_option_id: MEAL_ID },
        { rsvp_id: 'r3', guest_id: PLUS_ONE_ID, meal_option_id: MEAL_ID },
      ],
      songRequests: [{ household_id: HH_ID, title: 'Volare', artist: 'Modugno' }],
      guestMessages: [{ household_id: HH_ID, body: 'Congratulations!' }],
    });

    const rsvp = map.get(HH_ID);
    expect(rsvp).toBeDefined();
    expect(rsvp?.revision).toBe(2);
    expect(rsvp?.responses).toHaveLength(2);
    expect(rsvp?.responses[0]).toMatchObject({ guestId: GUEST_A, attending: true, mealOptionId: MEAL_ID, dietaryRestrictions: 'Dairy free' });
    expect(rsvp?.responses[1]).toEqual({ guestId: GUEST_B, attending: false });
    expect(rsvp?.plusOne).toEqual({
      guestId: PLUS_ONE_ID,
      fullName: 'Matteo Conti',
      mealOptionId: MEAL_ID,
      dietaryRestrictions: 'Nut free',
    });
    expect(rsvp?.song).toEqual({ title: 'Volare', artist: 'Modugno' });
    expect(rsvp?.message).toBe('Congratulations!');
  });
});
