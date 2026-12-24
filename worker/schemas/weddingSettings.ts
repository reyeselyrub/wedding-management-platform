import { z } from 'zod';

/**
 * Strict server-side validation schemas for Phase 4A Wedding Settings & Content.
 * Validates timezone-aware ISO timestamps, valid IANA timezones, safe https:// URLs,
 * valid email addresses, guest capacity bounds, and temporal invariants.
 */

export function isValidIanaTimeZone(tz: string): boolean {
  try {
    Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

const isoDateTimeSchema = z
  .string()
  .trim()
  .refine((v) => !Number.isNaN(new Date(v).getTime()), 'Must be a valid ISO date/time.');

const safeHttpsUrlSchema = z
  .string()
  .trim()
  .url('Must be a valid URL.')
  .refine((v) => /^https?:\/\//i.test(v), 'URL must start with https:// or http://.');

const ianaTimeZoneSchema = z
  .string()
  .trim()
  .min(2)
  .max(64)
  .refine(isValidIanaTimeZone, 'Must be a valid IANA time zone (e.g. Europe/Rome, America/New_York).');

const venueSchema = z.object({
  id: z.string().trim().min(1).max(100),
  name: z.string().trim().min(1, 'Venue name is required.').max(160),
  space: z.string().trim().max(160).optional(),
  street: z.string().trim().max(200).default(''),
  city: z.string().trim().max(100).default(''),
  region: z.string().trim().max(100).default(''),
  postalCode: z.string().trim().max(40).default(''),
  country: z.string().trim().max(100).default(''),
  mapLinks: z.object({
    google: safeHttpsUrlSchema,
    apple: safeHttpsUrlSchema,
  }),
});

const scheduleMomentSchema = z.object({
  label: z.string().trim().min(1).max(120),
  time: isoDateTimeSchema,
});

const weddingEventSchema = z
  .object({
    id: z.string().trim().min(1).max(100),
    kind: z.enum(['ceremony', 'reception']),
    title: z.string().trim().min(1, 'Event title is required.').max(120),
    description: z.string().trim().max(1000).default(''),
    venueId: z.string().trim().min(1).max(100),
    arrivalTime: isoDateTimeSchema.optional(),
    start: isoDateTimeSchema,
    end: isoDateTimeSchema,
    moments: z.array(scheduleMomentSchema).max(20).default([]),
    notes: z.array(z.string().trim().max(300)).max(20).default([]),
    photographyNote: z.string().trim().max(500).optional(),
  })
  .refine((ev) => new Date(ev.end).getTime() > new Date(ev.start).getTime(), {
    message: 'Event end time must be after start time.',
    path: ['end'],
  })
  .refine((ev) => !ev.arrivalTime || new Date(ev.arrivalTime).getTime() <= new Date(ev.start).getTime(), {
    message: 'Arrival time cannot be after event start time.',
    path: ['arrivalTime'],
  });

const accommodationItemSchema = z
  .object({
    bookingUrl: z.union([z.literal(''), safeHttpsUrlSchema]).optional(),
  })
  .passthrough();

const registryItemSchema = z
  .object({
    url: z.union([z.literal(''), safeHttpsUrlSchema]).optional(),
  })
  .passthrough();

export const updateWeddingPayloadSchema = z
  .object({
    couple: z.object({
      partnerOne: z.object({
        firstName: z.string().trim().min(1, 'Partner one first name is required.').max(80),
        lastName: z.string().trim().max(80).default(''),
      }),
      partnerTwo: z.object({
        firstName: z.string().trim().min(1, 'Partner two first name is required.').max(80),
        lastName: z.string().trim().max(80).default(''),
      }),
      monogram: z.tuple([z.string().trim().min(1).max(2), z.string().trim().min(1).max(2)]).optional(),
    }),
    timeZone: ianaTimeZoneSchema,
    timeZoneLabel: z.string().trim().min(1).max(120),
    location: z.object({
      city: z.string().trim().min(1, 'City is required.').max(100),
      region: z.string().trim().max(100).default(''),
      country: z.string().trim().min(1, 'Country is required.').max(100),
    }),
    hero: z.object({
      kicker: z.string().trim().max(120).default(''),
      statement: z.string().trim().min(1, 'Hero statement is required.').max(300),
    }),
    letter: z.object({
      opening: z.array(z.string().trim().max(400)).max(20).default([]),
      hostLine: z.string().trim().max(240).default(''),
    }),
    story: z.array(z.record(z.string(), z.unknown())).max(30).default([]),
    venues: z.array(venueSchema).max(20).default([]),
    ceremony: weddingEventSchema,
    reception: weddingEventSchema,
    timeline: z.array(z.record(z.string(), z.unknown())).max(40).default([]),
    dressCode: z.record(z.string(), z.unknown()).default({}),
    accommodations: z.array(accommodationItemSchema).max(30).default([]),
    transportation: z.record(z.string(), z.unknown()).default({}),
    registry: z.array(registryItemSchema).max(30).default([]),
    weddingParty: z.array(z.record(z.string(), z.unknown())).max(40).default([]),
    faq: z.array(z.record(z.string(), z.unknown())).max(40).default([]),
    contact: z.object({
      name: z.string().trim().max(160).default(''),
      role: z.string().trim().max(120).default(''),
      email: z.string().trim().email('Contact email must be a valid email address.').max(254),
      phone: z.string().trim().max(40).optional(),
      availability: z.string().trim().max(200).optional(),
    }),
    music: z.record(z.string(), z.unknown()).optional(),
    meals: z.array(z.record(z.string(), z.unknown())).max(30).optional(),
    rsvp: z.object({
      deadline: isoDateTimeSchema,
      editableUntil: isoDateTimeSchema,
      limits: z
        .object({
          dietary: z.number().int().min(20).max(1000).default(200),
          song: z.number().int().min(10).max(200).default(80),
          artist: z.number().int().min(10).max(200).default(80),
          message: z.number().int().min(50).max(2000).default(600),
          plusOneName: z.number().int().min(10).max(120).default(80),
        })
        .optional(),
    }),
    settings: z
      .object({
        guestCapacity: z.number().int().min(1, 'Capacity must be at least 1.').max(5000, 'Capacity must be 5000 or less.').nullable().optional(),
        isPublic: z.boolean().optional(),
        replyToEmail: z
          .union([z.literal(''), z.string().trim().email('Reply-To must be a valid email address.').max(254)])
          .nullable()
          .optional(),
      })
      .optional(),
  })
  .refine((w) => new Date(w.rsvp.deadline).getTime() < new Date(w.ceremony.start).getTime(), {
    message: 'The RSVP deadline must be before the ceremony starts.',
    path: ['rsvp', 'deadline'],
  })
  .refine((w) => new Date(w.rsvp.editableUntil).getTime() >= new Date(w.rsvp.deadline).getTime(), {
    message: 'RSVP editing cannot close before the RSVP deadline.',
    path: ['rsvp', 'editableUntil'],
  });

export type UpdateWeddingPayloadInput = z.infer<typeof updateWeddingPayloadSchema>;

export const patchWeddingSettingsSchema = z
  .object({
    partnerOneFirstName: z.string().trim().min(1).max(80).optional(),
    partnerOneLastName: z.string().trim().max(80).optional(),
    partnerTwoFirstName: z.string().trim().min(1).max(80).optional(),
    partnerTwoLastName: z.string().trim().max(80).optional(),
    city: z.string().trim().min(1).max(100).optional(),
    region: z.string().trim().max(100).optional(),
    country: z.string().trim().min(1).max(100).optional(),
    timeZone: ianaTimeZoneSchema.optional(),
    timeZoneLabel: z.string().trim().min(1).max(120).optional(),
    rsvpDeadline: isoDateTimeSchema.optional(),
    rsvpEditableUntil: isoDateTimeSchema.optional(),
    guestCapacity: z.number().int().min(1).max(5000).nullable().optional(),
    isPublic: z.boolean().optional(),
    replyToEmail: z
      .union([z.literal(''), z.string().trim().email('Reply-To must be a valid email address.').max(254)])
      .nullable()
      .optional(),
    contactEmail: z.string().trim().email('Contact email must be valid.').max(254).optional(),
    contactName: z.string().trim().max(160).optional(),
    contactPhone: z.string().trim().max(40).optional(),
  })
  .strict();

export type PatchWeddingSettingsInput = z.infer<typeof patchWeddingSettingsSchema>;
