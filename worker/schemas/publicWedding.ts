import { z } from 'zod';

/**
 * Strict output projection schema for `GET /api/v1/public/weddings/:slug`.
 *
 * Defense-in-depth allowlist on top of PostgreSQL `public.get_public_wedding_site(p_slug)`:
 * Zod `.strip()` ensures no unexpected private columns (guests, households, invitations,
 * token hashes/ciphertexts, dietary notes, replyToEmail, audit logs, admin metadata)
 * can ever be serialized into a public HTTP response even if a future DB change adds columns.
 */

const publicEventSchema = z.object({
  id: z.string().uuid(),
  kind: z.enum(['ceremony', 'reception', 'welcome', 'brunch', 'other']),
  title: z.string(),
  description: z.string(),
  venueRef: z.string(),
  arrivalTime: z.string().nullable(),
  startsAt: z.string(),
  endsAt: z.string(),
  moments: z.array(z.unknown()),
  notes: z.array(z.string()),
  photographyNote: z.string().nullable(),
});

const publicMealOptionSchema = z.object({
  id: z.string().uuid(),
  label: z.string(),
  description: z.string(),
  category: z.enum(['chicken', 'beef', 'fish', 'vegetarian', 'vegan', 'kids', 'other']),
  childrenOnly: z.boolean(),
});

export const publicWeddingSiteSchema = z.object({
  wedding: z.object({
    id: z.string().uuid(),
    slug: z.string(),
    partnerOneFirstName: z.string(),
    partnerOneLastName: z.string(),
    partnerTwoFirstName: z.string(),
    partnerTwoLastName: z.string(),
    monogramOne: z.string(),
    monogramTwo: z.string(),
    city: z.string(),
    region: z.string(),
    country: z.string(),
    timeZone: z.string(),
    timeZoneLabel: z.string(),
    version: z.number().int().positive(),
  }),
  rsvpPolicy: z.object({
    deadline: z.string(),
    editableUntil: z.string(),
    maxDietaryLength: z.number().int().positive(),
    maxSongTitleLength: z.number().int().positive(),
    maxSongArtistLength: z.number().int().positive(),
    maxMessageLength: z.number().int().positive(),
    maxPlusOneNameLength: z.number().int().positive(),
  }),
  content: z.record(z.string(), z.unknown()),
  events: z.array(publicEventSchema),
  meals: z.array(publicMealOptionSchema),
});

export type PublicWeddingSite = z.infer<typeof publicWeddingSiteSchema>;
