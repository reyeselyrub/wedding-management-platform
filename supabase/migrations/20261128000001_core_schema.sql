-- =============================================================================
-- Migration 001: Multi-Tenant Wedding Platform Core Schema
-- =============================================================================
-- Architecture principles:
--  1. Every tenant-owned record belongs to a wedding via `wedding_id`.
--  2. Cross-tenant references are structurally prevented via composite foreign
--     keys `(wedding_id, <entity_id>)`.
--  3. Real weddings are PRIVATE by default (`wedding_settings.is_public = false`).
--  4. Plaintext production invitation tokens are NEVER stored; `invitations`
--     stores SHA-256 `token_hash` + AES-256-GCM `token_ciphertext` + unique
--     96-bit `token_nonce` + `key_version`.
--  5. Sensitive/historical records avoid unrestricted CASCADE deletes.
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;

-- Dedicated private schema for authorization & trigger helpers.
-- Never exposed through PostgREST (`supabase/config.jsonc` exposes `public` only).
CREATE SCHEMA IF NOT EXISTS app_security;

REVOKE ALL ON SCHEMA app_security FROM PUBLIC;
GRANT USAGE ON SCHEMA app_security TO authenticated, service_role;

-- Five approved dashboard roles matching `src/domain/permissions.ts`.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'wedding_role' AND typnamespace = 'public'::regnamespace) THEN
    CREATE TYPE public.wedding_role AS ENUM ('owner', 'partner', 'planner', 'coordinator', 'viewer');
  END IF;
END
$$;

-- -----------------------------------------------------------------------------
-- 1. weddings (Tenant Root)
-- -----------------------------------------------------------------------------
CREATE TABLE public.weddings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$' AND char_length(slug) BETWEEN 3 AND 80),
  custom_domain text UNIQUE CHECK (custom_domain IS NULL OR (custom_domain = lower(custom_domain) AND custom_domain ~ '^[a-z0-9.-]+\.[a-z]{2,}$')),
  partner_one_first_name text NOT NULL CHECK (btrim(partner_one_first_name) <> '' AND char_length(partner_one_first_name) <= 80),
  partner_one_last_name text NOT NULL DEFAULT '' CHECK (char_length(partner_one_last_name) <= 80),
  partner_two_first_name text NOT NULL CHECK (btrim(partner_two_first_name) <> '' AND char_length(partner_two_first_name) <= 80),
  partner_two_last_name text NOT NULL DEFAULT '' CHECK (char_length(partner_two_last_name) <= 80),
  monogram_one text NOT NULL CHECK (char_length(btrim(monogram_one)) = 1),
  monogram_two text NOT NULL CHECK (char_length(btrim(monogram_two)) = 1),
  city text NOT NULL CHECK (btrim(city) <> '' AND char_length(city) <= 100),
  region text NOT NULL DEFAULT '' CHECK (char_length(region) <= 100),
  country text NOT NULL CHECK (btrim(country) <> '' AND char_length(country) <= 100),
  time_zone text NOT NULL DEFAULT 'UTC' CHECK (btrim(time_zone) <> '' AND char_length(time_zone) <= 64),
  time_zone_label text NOT NULL DEFAULT 'UTC' CHECK (btrim(time_zone_label) <> '' AND char_length(time_zone_label) <= 120),
  archived_at timestamptz,
  retention_delete_at timestamptz,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid
);

-- -----------------------------------------------------------------------------
-- 2. profiles (Minimal identity mirror of auth.users — no roles stored here)
-- -----------------------------------------------------------------------------
CREATE TABLE public.profiles (
  id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  full_name text NOT NULL DEFAULT '' CHECK (char_length(full_name) <= 160),
  email text NOT NULL CHECK (email ~* '^[^\s@]+@[^\s@]+\.[^\s@]+$'),
  last_active_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX profiles_email_lower_uidx ON public.profiles (lower(email));

-- -----------------------------------------------------------------------------
-- 3. wedding_members (Wedding-scoped RBAC; supports multi-wedding users)
-- -----------------------------------------------------------------------------
CREATE TABLE public.wedding_members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  wedding_id uuid NOT NULL REFERENCES public.weddings(id) ON DELETE RESTRICT,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  role public.wedding_role NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'invited', 'revoked')),
  invited_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (wedding_id, user_id),
  CHECK ((status = 'revoked') = (revoked_at IS NOT NULL))
);

CREATE INDEX wedding_members_user_active_idx ON public.wedding_members (user_id, wedding_id) WHERE status = 'active' AND revoked_at IS NULL;
CREATE INDEX wedding_members_wedding_idx ON public.wedding_members (wedding_id);

-- -----------------------------------------------------------------------------
-- 4. wedding_settings (1:1 per wedding: privacy, RSVP deadlines/limits, email Reply-To)
-- -----------------------------------------------------------------------------
CREATE TABLE public.wedding_settings (
  wedding_id uuid PRIMARY KEY REFERENCES public.weddings(id) ON DELETE RESTRICT,
  -- Approved Decision #6: real weddings are private by default.
  is_public boolean NOT NULL DEFAULT false,
  rsvp_deadline timestamptz NOT NULL,
  rsvp_editable_until timestamptz NOT NULL,
  max_dietary_length integer NOT NULL DEFAULT 200 CHECK (max_dietary_length BETWEEN 20 AND 1000),
  max_song_title_length integer NOT NULL DEFAULT 80 CHECK (max_song_title_length BETWEEN 10 AND 200),
  max_song_artist_length integer NOT NULL DEFAULT 80 CHECK (max_song_artist_length BETWEEN 10 AND 200),
  max_message_length integer NOT NULL DEFAULT 600 CHECK (max_message_length BETWEEN 50 AND 2000),
  max_plus_one_name_length integer NOT NULL DEFAULT 80 CHECK (max_plus_one_name_length BETWEEN 10 AND 120),
  -- Approved Decision #4: central studio sending domain with verified per-wedding Reply-To.
  reply_to_email text CHECK (reply_to_email IS NULL OR reply_to_email ~* '^[^\s@]+@[^\s@]+\.[^\s@]+$'),
  reply_to_verified_at timestamptz,
  retention_days_after_wedding integer NOT NULL DEFAULT 365 CHECK (retention_days_after_wedding BETWEEN 30 AND 3650),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  CHECK (rsvp_editable_until >= rsvp_deadline),
  CHECK (reply_to_verified_at IS NULL OR reply_to_email IS NOT NULL)
);

-- -----------------------------------------------------------------------------
-- 5. website_content (1:1 per wedding: Website Editor 14-section editorial JSON)
-- -----------------------------------------------------------------------------
CREATE TABLE public.website_content (
  wedding_id uuid PRIMARY KEY REFERENCES public.weddings(id) ON DELETE RESTRICT,
  content jsonb NOT NULL CHECK (jsonb_typeof(content) = 'object'),
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  published_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL
);

-- -----------------------------------------------------------------------------
-- 6. events (Ceremony, reception, optional weekend events)
-- -----------------------------------------------------------------------------
CREATE TABLE public.events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  wedding_id uuid NOT NULL REFERENCES public.weddings(id) ON DELETE RESTRICT,
  kind text NOT NULL CHECK (kind IN ('ceremony', 'reception', 'welcome', 'brunch', 'other')),
  title text NOT NULL CHECK (btrim(title) <> '' AND char_length(title) <= 120),
  description text NOT NULL DEFAULT '' CHECK (char_length(description) <= 1000),
  venue_ref text NOT NULL CHECK (btrim(venue_ref) <> '' AND char_length(venue_ref) <= 100),
  arrival_time timestamptz,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  moments jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(moments) = 'array'),
  notes text[] NOT NULL DEFAULT '{}',
  photography_note text CHECK (photography_note IS NULL OR char_length(photography_note) <= 500),
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (wedding_id, id),
  CHECK (ends_at > starts_at),
  CHECK (arrival_time IS NULL OR arrival_time <= starts_at)
);

CREATE INDEX events_wedding_sort_idx ON public.events (wedding_id, sort_order, starts_at);

-- -----------------------------------------------------------------------------
-- 7. households (Invitation groups)
-- -----------------------------------------------------------------------------
CREATE TABLE public.households (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  wedding_id uuid NOT NULL REFERENCES public.weddings(id) ON DELETE RESTRICT,
  name text NOT NULL CHECK (btrim(name) <> '' AND char_length(name) <= 120),
  salutation text NOT NULL CHECK (btrim(salutation) <> '' AND char_length(salutation) <= 160),
  seats_allocated integer NOT NULL CHECK (seats_allocated BETWEEN 1 AND 20),
  plus_one_allowed boolean NOT NULL DEFAULT false,
  tags text[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (wedding_id, id)
);

CREATE UNIQUE INDEX households_wedding_name_uidx ON public.households (wedding_id, lower(btrim(name)));
CREATE INDEX households_wedding_idx ON public.households (wedding_id);

-- -----------------------------------------------------------------------------
-- 8. guests (Individual guests & named plus-ones)
-- -----------------------------------------------------------------------------
CREATE TABLE public.guests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  wedding_id uuid NOT NULL REFERENCES public.weddings(id) ON DELETE RESTRICT,
  household_id uuid NOT NULL,
  first_name text NOT NULL CHECK (btrim(first_name) <> '' AND char_length(first_name) <= 80),
  last_name text NOT NULL DEFAULT '' CHECK (char_length(last_name) <= 80),
  email text CHECK (email IS NULL OR email ~* '^[^\s@]+@[^\s@]+\.[^\s@]+$'),
  phone text CHECK (phone IS NULL OR char_length(phone) <= 40),
  age_group text NOT NULL DEFAULT 'adult' CHECK (age_group IN ('adult', 'child')),
  is_primary boolean NOT NULL DEFAULT false,
  plus_one_of uuid,
  notes text CHECK (notes IS NULL OR char_length(notes) <= 500),
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (wedding_id, id),
  FOREIGN KEY (wedding_id, household_id) REFERENCES public.households(wedding_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (wedding_id, plus_one_of) REFERENCES public.guests(wedding_id, id) ON DELETE RESTRICT,
  CHECK (plus_one_of IS NULL OR plus_one_of <> id),
  CHECK (NOT (is_primary AND plus_one_of IS NOT NULL)),
  CHECK (plus_one_of IS NULL OR age_group = 'adult')
);

CREATE UNIQUE INDEX guests_one_active_primary_per_household_uidx
  ON public.guests (wedding_id, household_id)
  WHERE is_primary AND archived_at IS NULL;

CREATE UNIQUE INDEX guests_one_active_plus_one_per_host_uidx
  ON public.guests (wedding_id, plus_one_of)
  WHERE plus_one_of IS NOT NULL AND archived_at IS NULL;

CREATE INDEX guests_wedding_household_idx ON public.guests (wedding_id, household_id);
CREATE INDEX guests_wedding_email_idx ON public.guests (wedding_id, lower(email)) WHERE email IS NOT NULL AND archived_at IS NULL;

-- -----------------------------------------------------------------------------
-- 9. invitations (Approved Decision #1: SHA-256 hash + AES-256-GCM ciphertext)
-- -----------------------------------------------------------------------------
CREATE TABLE public.invitations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  wedding_id uuid NOT NULL REFERENCES public.weddings(id) ON DELETE RESTRICT,
  household_id uuid NOT NULL,
  -- 32-byte SHA-256 digest of the opaque CSPRNG token for constant-time lookup.
  token_hash bytea NOT NULL UNIQUE CHECK (octet_length(token_hash) = 32),
  -- AES-256-GCM ciphertext + 16-byte authentication tag (encrypted server-side; key stays outside DB).
  token_ciphertext bytea NOT NULL CHECK (octet_length(token_ciphertext) >= 24),
  -- Globally unique 96-bit (12-byte) AES-GCM nonce; never reused across encryptions.
  token_nonce bytea NOT NULL UNIQUE CHECK (octet_length(token_nonce) = 12),
  -- Key rotation identifier referencing server-side KEK/DEK version.
  key_version smallint NOT NULL DEFAULT 1 CHECK (key_version >= 1),
  status text NOT NULL DEFAULT 'not_sent' CHECK (status IN ('not_sent', 'sent', 'opened', 'rsvp_complete', 'declined', 'delivery_failed')),
  sent_at timestamptz,
  opened_at timestamptz,
  last_reminder_at timestamptz,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  revoked_reason text CHECK (revoked_reason IS NULL OR char_length(revoked_reason) <= 240),
  replaced_by_invitation_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (wedding_id, id),
  FOREIGN KEY (wedding_id, household_id) REFERENCES public.households(wedding_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (wedding_id, replaced_by_invitation_id) REFERENCES public.invitations(wedding_id, id) ON DELETE SET NULL,
  CHECK (replaced_by_invitation_id IS NULL OR replaced_by_invitation_id <> id),
  CHECK (replaced_by_invitation_id IS NULL OR revoked_at IS NOT NULL)
);

-- At most one active (non-revoked) invitation per household at a time.
CREATE UNIQUE INDEX invitations_one_active_per_household_uidx
  ON public.invitations (wedding_id, household_id)
  WHERE revoked_at IS NULL;

CREATE INDEX invitations_wedding_status_idx ON public.invitations (wedding_id, status);

-- -----------------------------------------------------------------------------
-- 10. event_invitations (Which events each household is invited to)
-- -----------------------------------------------------------------------------
CREATE TABLE public.event_invitations (
  wedding_id uuid NOT NULL REFERENCES public.weddings(id) ON DELETE RESTRICT,
  household_id uuid NOT NULL,
  event_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (wedding_id, household_id, event_id),
  FOREIGN KEY (wedding_id, household_id) REFERENCES public.households(wedding_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (wedding_id, event_id) REFERENCES public.events(wedding_id, id) ON DELETE RESTRICT
);

CREATE INDEX event_invitations_wedding_event_idx ON public.event_invitations (wedding_id, event_id);

-- -----------------------------------------------------------------------------
-- 11. rsvps (Per-guest, per-event RSVP with revision concurrency)
-- -----------------------------------------------------------------------------
CREATE TABLE public.rsvps (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  wedding_id uuid NOT NULL REFERENCES public.weddings(id) ON DELETE RESTRICT,
  household_id uuid NOT NULL,
  invitation_id uuid NOT NULL,
  event_id uuid NOT NULL,
  guest_id uuid NOT NULL,
  status text NOT NULL CHECK (status IN ('attending', 'declined', 'pending')),
  dietary_restrictions text CHECK (dietary_restrictions IS NULL OR char_length(dietary_restrictions) <= 1000),
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  submitted_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by_actor text NOT NULL DEFAULT 'guest' CHECK (updated_by_actor IN ('guest', 'team', 'system')),
  UNIQUE (wedding_id, id),
  -- Prevents duplicate RSVPs for the same guest on the same event.
  UNIQUE (wedding_id, event_id, guest_id),
  FOREIGN KEY (wedding_id, household_id) REFERENCES public.households(wedding_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (wedding_id, invitation_id) REFERENCES public.invitations(wedding_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (wedding_id, guest_id) REFERENCES public.guests(wedding_id, id) ON DELETE RESTRICT,
  -- Prevents RSVPing to an event the household was never invited to.
  FOREIGN KEY (wedding_id, household_id, event_id) REFERENCES public.event_invitations(wedding_id, household_id, event_id) ON DELETE RESTRICT
);

CREATE INDEX rsvps_wedding_household_idx ON public.rsvps (wedding_id, household_id);
CREATE INDEX rsvps_wedding_status_idx ON public.rsvps (wedding_id, status);

-- -----------------------------------------------------------------------------
-- 12. meal_options (Configurable menu options per wedding)
-- -----------------------------------------------------------------------------
CREATE TABLE public.meal_options (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  wedding_id uuid NOT NULL REFERENCES public.weddings(id) ON DELETE RESTRICT,
  label text NOT NULL CHECK (btrim(label) <> '' AND char_length(label) <= 60),
  description text NOT NULL DEFAULT '' CHECK (char_length(description) <= 140),
  category text NOT NULL CHECK (category IN ('chicken', 'beef', 'fish', 'vegetarian', 'vegan', 'kids', 'other')),
  children_only boolean NOT NULL DEFAULT false,
  active boolean NOT NULL DEFAULT true,
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (wedding_id, id)
);

CREATE UNIQUE INDEX meal_options_wedding_label_uidx ON public.meal_options (wedding_id, lower(btrim(label)));
CREATE INDEX meal_options_wedding_sort_idx ON public.meal_options (wedding_id, sort_order);

-- -----------------------------------------------------------------------------
-- 13. meal_selections (1:1 per attending RSVP; RESTRICT protects active choices)
-- -----------------------------------------------------------------------------
CREATE TABLE public.meal_selections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  wedding_id uuid NOT NULL REFERENCES public.weddings(id) ON DELETE RESTRICT,
  rsvp_id uuid NOT NULL,
  guest_id uuid NOT NULL,
  meal_option_id uuid NOT NULL,
  dietary_notes text CHECK (dietary_notes IS NULL OR char_length(dietary_notes) <= 1000),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (wedding_id, rsvp_id),
  FOREIGN KEY (wedding_id, rsvp_id) REFERENCES public.rsvps(wedding_id, id) ON DELETE CASCADE,
  FOREIGN KEY (wedding_id, guest_id) REFERENCES public.guests(wedding_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (wedding_id, meal_option_id) REFERENCES public.meal_options(wedding_id, id) ON DELETE RESTRICT
);

CREATE INDEX meal_selections_wedding_option_idx ON public.meal_selections (wedding_id, meal_option_id);

-- -----------------------------------------------------------------------------
-- 14. seating_tables
-- -----------------------------------------------------------------------------
CREATE TABLE public.seating_tables (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  wedding_id uuid NOT NULL REFERENCES public.weddings(id) ON DELETE RESTRICT,
  name text NOT NULL CHECK (btrim(name) <> '' AND char_length(name) <= 40),
  capacity integer NOT NULL CHECK (capacity BETWEEN 1 AND 30),
  shape text NOT NULL CHECK (shape IN ('round', 'long')),
  notes text CHECK (notes IS NULL OR char_length(notes) <= 300),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (wedding_id, id)
);

CREATE UNIQUE INDEX seating_tables_wedding_name_uidx ON public.seating_tables (wedding_id, lower(btrim(name)));

-- -----------------------------------------------------------------------------
-- 15. seating_assignments (At most 1 active seat per guest per wedding)
-- -----------------------------------------------------------------------------
CREATE TABLE public.seating_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  wedding_id uuid NOT NULL REFERENCES public.weddings(id) ON DELETE RESTRICT,
  table_id uuid NOT NULL,
  guest_id uuid NOT NULL,
  seat_number integer CHECK (seat_number IS NULL OR seat_number >= 1),
  assigned_at timestamptz NOT NULL DEFAULT now(),
  assigned_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  -- Prevents assigning a guest to multiple tables simultaneously.
  UNIQUE (wedding_id, guest_id),
  -- Deleting a table unassigns its guests without deleting guest records.
  FOREIGN KEY (wedding_id, table_id) REFERENCES public.seating_tables(wedding_id, id) ON DELETE CASCADE,
  FOREIGN KEY (wedding_id, guest_id) REFERENCES public.guests(wedding_id, id) ON DELETE RESTRICT
);

CREATE INDEX seating_assignments_wedding_table_idx ON public.seating_assignments (wedding_id, table_id);

-- -----------------------------------------------------------------------------
-- 16. song_requests (1 per household, updated on RSVP edit)
-- -----------------------------------------------------------------------------
CREATE TABLE public.song_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  wedding_id uuid NOT NULL REFERENCES public.weddings(id) ON DELETE RESTRICT,
  household_id uuid NOT NULL,
  requested_by text NOT NULL CHECK (btrim(requested_by) <> '' AND char_length(requested_by) <= 160),
  title text NOT NULL CHECK (btrim(title) <> '' AND char_length(title) <= 200),
  artist text NOT NULL DEFAULT '' CHECK (char_length(artist) <= 200),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (wedding_id, household_id),
  FOREIGN KEY (wedding_id, household_id) REFERENCES public.households(wedding_id, id) ON DELETE RESTRICT
);

CREATE INDEX song_requests_wedding_idx ON public.song_requests (wedding_id);

-- -----------------------------------------------------------------------------
-- 17. guest_messages (1 private note per household, visible to team only)
-- -----------------------------------------------------------------------------
CREATE TABLE public.guest_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  wedding_id uuid NOT NULL REFERENCES public.weddings(id) ON DELETE RESTRICT,
  household_id uuid NOT NULL,
  author_name text NOT NULL CHECK (btrim(author_name) <> '' AND char_length(author_name) <= 160),
  body text NOT NULL CHECK (btrim(body) <> '' AND char_length(body) <= 2000),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (wedding_id, household_id),
  FOREIGN KEY (wedding_id, household_id) REFERENCES public.households(wedding_id, id) ON DELETE RESTRICT
);

CREATE INDEX guest_messages_wedding_created_idx ON public.guest_messages (wedding_id, created_at DESC);

-- -----------------------------------------------------------------------------
-- 18. email_templates (Per-wedding reminder & confirmation copy)
-- -----------------------------------------------------------------------------
CREATE TABLE public.email_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  wedding_id uuid NOT NULL REFERENCES public.weddings(id) ON DELETE RESTRICT,
  kind text NOT NULL CHECK (kind IN ('invitation', 'rsvp_deadline', 'wedding_week', 'rsvp_confirmation')),
  subject_template text NOT NULL CHECK (btrim(subject_template) <> '' AND char_length(subject_template) <= 240),
  body_template text NOT NULL CHECK (btrim(body_template) <> '' AND char_length(body_template) <= 8000),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  UNIQUE (wedding_id, kind)
);

-- -----------------------------------------------------------------------------
-- 19. email_deliveries (Transactional email & Resend webhook status tracking)
-- -----------------------------------------------------------------------------
CREATE TABLE public.email_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  wedding_id uuid NOT NULL REFERENCES public.weddings(id) ON DELETE RESTRICT,
  batch_id uuid NOT NULL DEFAULT gen_random_uuid(),
  household_id uuid,
  invitation_id uuid,
  kind text NOT NULL CHECK (kind IN ('invitation', 'rsvp_deadline', 'wedding_week', 'rsvp_confirmation', 'resend', 'test')),
  subject text NOT NULL CHECK (btrim(subject) <> '' AND char_length(subject) <= 240),
  recipient_email text NOT NULL CHECK (recipient_email ~* '^[^\s@]+@[^\s@]+\.[^\s@]+$'),
  reply_to_email text CHECK (reply_to_email IS NULL OR reply_to_email ~* '^[^\s@]+@[^\s@]+\.[^\s@]+$'),
  provider_message_id text UNIQUE,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sent', 'delivered', 'bounced', 'complained', 'failed')),
  error_reason text CHECK (error_reason IS NULL OR char_length(error_reason) <= 500),
  sent_at timestamptz,
  delivered_at timestamptz,
  bounced_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  FOREIGN KEY (wedding_id, household_id) REFERENCES public.households(wedding_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (wedding_id, invitation_id) REFERENCES public.invitations(wedding_id, id) ON DELETE RESTRICT
);

CREATE INDEX email_deliveries_wedding_created_idx ON public.email_deliveries (wedding_id, created_at DESC);
CREATE INDEX email_deliveries_batch_idx ON public.email_deliveries (wedding_id, batch_id);

-- -----------------------------------------------------------------------------
-- 20. import_jobs (Audit trail for spreadsheet imports & data exports)
-- -----------------------------------------------------------------------------
CREATE TABLE public.import_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  wedding_id uuid NOT NULL REFERENCES public.weddings(id) ON DELETE RESTRICT,
  job_kind text NOT NULL DEFAULT 'guest_import' CHECK (job_kind IN ('guest_import', 'data_export')),
  file_name text NOT NULL CHECK (btrim(file_name) <> '' AND char_length(file_name) <= 255),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'completed', 'failed')),
  rows_submitted integer NOT NULL DEFAULT 0 CHECK (rows_submitted BETWEEN 0 AND 1000),
  households_created integer NOT NULL DEFAULT 0 CHECK (households_created >= 0),
  guests_created integer NOT NULL DEFAULT 0 CHECK (guests_created >= 0),
  error_summary text CHECK (error_summary IS NULL OR char_length(error_summary) <= 1000),
  created_by uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);

CREATE INDEX import_jobs_wedding_created_idx ON public.import_jobs (wedding_id, created_at DESC);

-- -----------------------------------------------------------------------------
-- 21. audit_logs (Append-only immutable audit trail)
-- -----------------------------------------------------------------------------
CREATE TABLE public.audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  wedding_id uuid NOT NULL REFERENCES public.weddings(id) ON DELETE RESTRICT,
  event_type text NOT NULL CHECK (btrim(event_type) <> '' AND char_length(event_type) <= 80),
  occurred_at timestamptz NOT NULL DEFAULT now(),
  actor_kind text NOT NULL CHECK (actor_kind IN ('guest', 'user', 'system')),
  actor_id uuid,
  actor_name text NOT NULL CHECK (btrim(actor_name) <> '' AND char_length(actor_name) <= 160),
  household_id uuid,
  invitation_id uuid,
  summary text NOT NULL CHECK (btrim(summary) <> '' AND char_length(summary) <= 500),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(metadata) = 'object'),
  FOREIGN KEY (wedding_id, household_id) REFERENCES public.households(wedding_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (wedding_id, invitation_id) REFERENCES public.invitations(wedding_id, id) ON DELETE RESTRICT
);

CREATE INDEX audit_logs_wedding_occurred_idx ON public.audit_logs (wedding_id, occurred_at DESC);
CREATE INDEX audit_logs_wedding_household_idx ON public.audit_logs (wedding_id, household_id, occurred_at ASC) WHERE household_id IS NOT NULL;
