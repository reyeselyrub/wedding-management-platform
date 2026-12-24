import { describe, expect, it } from 'vitest';
import {
  createGuestsRequestSchema,
  createHouseholdSchema,
  listGuestsQuerySchema,
  moveGuestHouseholdSchema,
  updateGuestSchema,
  updateHouseholdSchema,
} from '../../schemas/guests';
import { patchWeddingSettingsSchema, updateWeddingPayloadSchema } from '../../schemas/weddingSettings';

function buildValidWeddingPayload() {
  return {
    couple: {
      partnerOne: { firstName: 'Clara', lastName: 'Moretti' },
      partnerTwo: { firstName: 'Julian', lastName: 'Vance' },
      monogram: ['C', 'J'] as [string, string],
    },
    timeZone: 'Europe/Rome',
    timeZoneLabel: 'CEST',
    location: { city: 'Florence', region: 'Tuscany', country: 'Italy' },
    hero: { kicker: 'Together with their families', statement: 'Celebrate with us in Tuscany.' },
    letter: { opening: ['Dear friends,'], hostLine: 'Clara & Julian' },
    story: [],
    venues: [
      {
        id: 'venue-1',
        name: 'Villa Aurelia',
        street: 'Via Roma 12',
        city: 'Florence',
        region: 'Tuscany',
        postalCode: '50100',
        country: 'Italy',
        mapLinks: {
          google: 'https://maps.google.com/?q=Florence',
          apple: 'https://maps.apple.com/?q=Florence',
        },
      },
    ],
    ceremony: {
      id: 'ceremony',
      kind: 'ceremony' as const,
      title: 'The Ceremony',
      description: 'Garden vows.',
      venueId: 'venue-1',
      start: '2027-06-19T16:00:00+02:00',
      end: '2027-06-19T17:00:00+02:00',
      moments: [],
      notes: [],
    },
    reception: {
      id: 'reception',
      kind: 'reception' as const,
      title: 'The Reception',
      description: 'Dinner under the stars.',
      venueId: 'venue-1',
      start: '2027-06-19T17:30:00+02:00',
      end: '2027-06-19T23:30:00+02:00',
      moments: [{ label: 'Cocktails', time: '2027-06-19T17:30:00+02:00' }],
      notes: [],
    },
    timeline: [],
    dressCode: {
      name: 'Black Tie Optional',
      summary: 'Formal evening attire.',
      details: [],
      palette: [{ name: 'Ivory', hex: '#FAF7F2' }],
      paletteNote: '',
      inspiration: [],
    },
    accommodations: [],
    transportation: { parking: 'On-site', shuttles: [], rideshare: 'Available' },
    registry: [],
    registryNote: '',
    weddingParty: [],
    faq: [],
    contact: { name: 'Elena', role: 'Planner', email: 'planner@example.test' },
    music: { title: 'Prelude', artist: 'Ensemble', label: 'Studio', src: null, licenseNote: 'Licensed' },
    meals: [],
    rsvp: {
      deadline: '2027-05-01T23:59:00+02:00',
      editableUntil: '2027-05-15T23:59:00+02:00',
      limits: { dietary: 240, song: 120, artist: 120, message: 500, plusOneName: 80 },
    },
    settings: {
      isPublic: false,
      guestCapacity: 150,
      replyToEmail: 'rsvp@example.test',
    },
  };
}

describe('Phase 4A Wedding Settings validation schemas', () => {
  it('accepts valid full wedding update and partial settings patch payloads', () => {
    expect(updateWeddingPayloadSchema.safeParse(buildValidWeddingPayload()).success).toBe(true);
    expect(
      patchWeddingSettingsSchema.safeParse({
        city: 'Siena',
        timeZone: 'America/New_York',
        timeZoneLabel: 'ET',
        guestCapacity: 180,
        isPublic: true,
        replyToEmail: 'couple@example.test',
      }).success,
    ).toBe(true);
  });

  it('rejects invalid IANA time zones, inverted event timestamps, and RSVP deadlines after ceremony', () => {
    const badTz = buildValidWeddingPayload();
    badTz.timeZone = 'Mars/Olympus';
    expect(updateWeddingPayloadSchema.safeParse(badTz).success).toBe(false);

    const badCeremony = buildValidWeddingPayload();
    badCeremony.ceremony.end = '2027-06-19T15:30:00+02:00';
    expect(updateWeddingPayloadSchema.safeParse(badCeremony).success).toBe(false);

    const badDeadline = buildValidWeddingPayload();
    badDeadline.rsvp.deadline = '2027-06-20T12:00:00+02:00';
    expect(updateWeddingPayloadSchema.safeParse(badDeadline).success).toBe(false);

    const badEditCutoff = buildValidWeddingPayload();
    badEditCutoff.rsvp.editableUntil = '2027-04-01T12:00:00+02:00';
    expect(updateWeddingPayloadSchema.safeParse(badEditCutoff).success).toBe(false);
  });

  it('rejects javascript: URLs and out-of-range guest capacity values', () => {
    const badUrl = buildValidWeddingPayload();
    badUrl.venues[0]!.mapLinks.google = 'javascript:alert(1)';
    expect(updateWeddingPayloadSchema.safeParse(badUrl).success).toBe(false);

    expect(patchWeddingSettingsSchema.safeParse({ guestCapacity: 0 }).success).toBe(false);
    expect(patchWeddingSettingsSchema.safeParse({ guestCapacity: 9999 }).success).toBe(false);
    expect(patchWeddingSettingsSchema.safeParse({ guestCapacity: null }).success).toBe(true);
  });
});

describe('Phase 4A Guest & Household validation schemas', () => {
  it('validates guest creation batches and rejects empty lists or invalid emails', () => {
    const valid = createGuestsRequestSchema.safeParse({
      household: { kind: 'new', name: 'Moretti Family', salutation: 'Anna & Luca', tags: ['family'] },
      plusOneAllowed: false,
      guests: [{ firstName: 'Anna', lastName: 'Moretti', email: 'anna@example.test', ageGroup: 'adult', dietaryNotes: 'Gluten free' }],
    });
    expect(valid.success).toBe(true);

    expect(
      createGuestsRequestSchema.safeParse({
        household: { kind: 'new', name: 'Empty' },
        plusOneAllowed: false,
        guests: [],
      }).success,
    ).toBe(false);

    expect(
      updateGuestSchema.safeParse({ email: 'not-an-email' }).success,
    ).toBe(false);
  });

  it('validates household creation, updates, move/split union, and query pagination bounds', () => {
    expect(createHouseholdSchema.safeParse({ name: 'Vance Household', plusOneAllowed: true, tags: ['friends'] }).success).toBe(true);
    expect(createHouseholdSchema.safeParse({ name: '   ' }).success).toBe(false);
    expect(updateHouseholdSchema.safeParse({ salutation: 'Jordan & Sam' }).success).toBe(true);

    expect(
      moveGuestHouseholdSchema.safeParse({ targetHouseholdId: '11111111-1111-4111-8111-111111111111', makePrimary: true }).success,
    ).toBe(true);
    expect(
      moveGuestHouseholdSchema.safeParse({ splitToNewHousehold: { name: 'Split Household' } }).success,
    ).toBe(true);
    expect(moveGuestHouseholdSchema.safeParse({}).success).toBe(false);

    expect(listGuestsQuerySchema.safeParse({ page: '1', pageSize: '50', archived: 'true' }).success).toBe(true);
    expect(listGuestsQuerySchema.safeParse({ pageSize: '9999' }).success).toBe(false);
  });
});
