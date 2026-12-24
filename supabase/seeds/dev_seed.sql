-- =============================================================================
-- Local Development & Test Seed (Fictional Multi-Tenant Dataset)
-- =============================================================================
-- WARNING: NEVER run this file against staging or production databases.
-- Contains 100% fictional test data for TWO completely independent weddings:
--   - Wedding A (`alexander-isabelle`): Explicitly public portfolio wedding.
--   - Wedding B (`clara-matteo`): Private-by-default client wedding.
-- All emails use RFC 2606 reserved domains (`@example.com` / `@example.invalid`).
-- No plaintext invitation tokens are stored; hashes/ciphertexts/nonces are
-- deterministic synthetic test values.
-- =============================================================================

DO $$
BEGIN
  IF current_setting('app.environment', true) = 'production' THEN
    RAISE EXCEPTION 'Refusing to execute dev_seed.sql in a production environment';
  END IF;
END;
$$;

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. Auth Users (triggers `public.profiles` sync automatically)
-- -----------------------------------------------------------------------------
-- Password for all local dev users: `LocalDevOnly-NotProd-2026!` (never used in prod)
INSERT INTO auth.users (
  id,
  instance_id,
  aud,
  role,
  email,
  encrypted_password,
  email_confirmed_at,
  raw_app_meta_data,
  raw_user_meta_data,
  created_at,
  updated_at,
  confirmation_token,
  recovery_token,
  email_change_token_new,
  email_change
)
VALUES
  -- Wedding A team (all 5 roles + 1 revoked member)
  ('aaaa0001-0000-4000-8000-000000000001', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'alexander@example.com',       extensions.crypt('LocalDevOnly-NotProd-2026!', extensions.gen_salt('bf')), now(), '{"provider":"email","providers":["email"]}'::jsonb, '{"full_name":"Alexander Vance"}'::jsonb,   now(), now(), '', '', '', ''),
  ('aaaa0002-0000-4000-8000-000000000002', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'isabelle@example.com',        extensions.crypt('LocalDevOnly-NotProd-2026!', extensions.gen_salt('bf')), now(), '{"provider":"email","providers":["email"]}'::jsonb, '{"full_name":"Isabelle Laurent"}'::jsonb,  now(), now(), '', '', '', ''),
  -- Multi-wedding user: planner on Wedding A, viewer on Wedding B
  ('aaaa0003-0000-4000-8000-000000000003', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'camille.planner@example.com', extensions.crypt('LocalDevOnly-NotProd-2026!', extensions.gen_salt('bf')), now(), '{"provider":"email","providers":["email"]}'::jsonb, '{"full_name":"Camille Moreau"}'::jsonb,    now(), now(), '', '', '', ''),
  ('aaaa0004-0000-4000-8000-000000000004', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'henri.coord@example.com',     extensions.crypt('LocalDevOnly-NotProd-2026!', extensions.gen_salt('bf')), now(), '{"provider":"email","providers":["email"]}'::jsonb, '{"full_name":"Henri Bernard"}'::jsonb,     now(), now(), '', '', '', ''),
  ('aaaa0005-0000-4000-8000-000000000005', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'marie.viewer@example.com',    extensions.crypt('LocalDevOnly-NotProd-2026!', extensions.gen_salt('bf')), now(), '{"provider":"email","providers":["email"]}'::jsonb, '{"full_name":"Marie Laurent"}'::jsonb,     now(), now(), '', '', '', ''),
  ('aaaa0006-0000-4000-8000-000000000006', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'revoked@example.com',         extensions.crypt('LocalDevOnly-NotProd-2026!', extensions.gen_salt('bf')), now(), '{"provider":"email","providers":["email"]}'::jsonb, '{"full_name":"Former Coordinator"}'::jsonb, now(), now(), '', '', '', ''),
  -- Wedding B team
  ('bbbb0001-0000-4000-8000-000000000001', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'clara@example.com',           extensions.crypt('LocalDevOnly-NotProd-2026!', extensions.gen_salt('bf')), now(), '{"provider":"email","providers":["email"]}'::jsonb, '{"full_name":"Clara Rossi"}'::jsonb,       now(), now(), '', '', '', ''),
  ('bbbb0002-0000-4000-8000-000000000002', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'matteo@example.com',          extensions.crypt('LocalDevOnly-NotProd-2026!', extensions.gen_salt('bf')), now(), '{"provider":"email","providers":["email"]}'::jsonb, '{"full_name":"Matteo Conti"}'::jsonb,      now(), now(), '', '', '', ''),
  -- Authenticated user with ZERO wedding memberships
  ('cccc0001-0000-4000-8000-000000000001', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'outsider@example.com',        extensions.crypt('LocalDevOnly-NotProd-2026!', extensions.gen_salt('bf')), now(), '{"provider":"email","providers":["email"]}'::jsonb, '{"full_name":"External User"}'::jsonb,     now(), now(), '', '', '', '')
ON CONFLICT (id) DO NOTHING;

-- -----------------------------------------------------------------------------
-- 2. Two Independent Weddings
-- -----------------------------------------------------------------------------
INSERT INTO public.weddings (
  id, slug, partner_one_first_name, partner_one_last_name,
  partner_two_first_name, partner_two_last_name,
  monogram_one, monogram_two,
  city, region, country, time_zone, time_zone_label
)
VALUES
  -- Wedding A: Alexander & Isabelle (portfolio demo wedding)
  (
    '11111111-1111-4111-8111-111111111111',
    'alexander-isabelle',
    'Alexander', 'Vance',
    'Isabelle', 'Laurent',
    'A', 'I',
    'Lenno', 'Lake Como', 'Italy',
    'Europe/Rome', 'Central European Summer Time (CEST)'
  ),
  -- Wedding B: Clara & Matteo (private-by-default client wedding)
  (
    '22222222-2222-4222-8222-222222222222',
    'clara-matteo',
    'Clara', 'Rossi',
    'Matteo', 'Conti',
    'C', 'M',
    'Fiesole', 'Tuscany', 'Italy',
    'Europe/Rome', 'Central European Summer Time (CEST)'
  );

-- -----------------------------------------------------------------------------
-- 3. Wedding Memberships (all 5 roles, multi-wedding user, revoked user)
-- -----------------------------------------------------------------------------
INSERT INTO public.wedding_members (id, wedding_id, user_id, role, status, invited_by, revoked_at)
VALUES
  -- Wedding A
  ('a0000001-0000-4000-8000-000000000001', '11111111-1111-4111-8111-111111111111', 'aaaa0001-0000-4000-8000-000000000001', 'owner',       'active',  NULL,                                   NULL),
  ('a0000001-0000-4000-8000-000000000002', '11111111-1111-4111-8111-111111111111', 'aaaa0002-0000-4000-8000-000000000002', 'partner',     'active',  'aaaa0001-0000-4000-8000-000000000001', NULL),
  ('a0000001-0000-4000-8000-000000000003', '11111111-1111-4111-8111-111111111111', 'aaaa0003-0000-4000-8000-000000000003', 'planner',     'active',  'aaaa0001-0000-4000-8000-000000000001', NULL),
  ('a0000001-0000-4000-8000-000000000004', '11111111-1111-4111-8111-111111111111', 'aaaa0004-0000-4000-8000-000000000004', 'coordinator', 'active',  'aaaa0001-0000-4000-8000-000000000001', NULL),
  ('a0000001-0000-4000-8000-000000000005', '11111111-1111-4111-8111-111111111111', 'aaaa0005-0000-4000-8000-000000000005', 'viewer',      'active',  'aaaa0001-0000-4000-8000-000000000001', NULL),
  ('a0000001-0000-4000-8000-000000000006', '11111111-1111-4111-8111-111111111111', 'aaaa0006-0000-4000-8000-000000000006', 'coordinator', 'revoked', 'aaaa0001-0000-4000-8000-000000000001', now() - interval '10 days'),
  -- Wedding B (note Camille is planner on A, viewer on B)
  ('b0000001-0000-4000-8000-000000000001', '22222222-2222-4222-8222-222222222222', 'bbbb0001-0000-4000-8000-000000000001', 'owner',       'active',  NULL,                                   NULL),
  ('b0000001-0000-4000-8000-000000000002', '22222222-2222-4222-8222-222222222222', 'bbbb0002-0000-4000-8000-000000000002', 'partner',     'active',  'bbbb0001-0000-4000-8000-000000000001', NULL),
  ('b0000001-0000-4000-8000-000000000003', '22222222-2222-4222-8222-222222222222', 'aaaa0003-0000-4000-8000-000000000003', 'viewer',      'active',  'bbbb0001-0000-4000-8000-000000000001', NULL);

-- -----------------------------------------------------------------------------
-- 4. Wedding Settings (Wedding A = explicitly public; Wedding B = private default)
-- -----------------------------------------------------------------------------
INSERT INTO public.wedding_settings (
  wedding_id, is_public, rsvp_deadline, rsvp_editable_until,
  reply_to_email, reply_to_verified_at, retention_days_after_wedding
)
VALUES
  (
    '11111111-1111-4111-8111-111111111111',
    true,
    '2026-08-01T23:59:59+02:00',
    '2026-09-01T23:59:59+02:00',
    'rsvp-alexander-isabelle@example.invalid',
    now() - interval '30 days',
    365
  ),
  (
    '22222222-2222-4222-8222-222222222222',
    false,
    '2027-04-15T23:59:59+02:00',
    '2027-05-15T23:59:59+02:00',
    'rsvp-clara-matteo@example.invalid',
    now() - interval '15 days',
    180
  );

-- -----------------------------------------------------------------------------
-- 5. Website Content
-- -----------------------------------------------------------------------------
INSERT INTO public.website_content (wedding_id, content, published_at, updated_by)
VALUES
  (
    '11111111-1111-4111-8111-111111111111',
    '{
      "hero": {
        "eyebrow": "Together with their families",
        "headline": "Alexander & Isabelle",
        "dateLabel": "September 12, 2026",
        "locationLabel": "Lake Como, Italy"
      },
      "story": {
        "heading": "Our Story",
        "summary": "An autumn afternoon in Milan led to a lifetime overlooking Lake Como."
      },
      "dressCode": {
        "title": "Black Tie Optional",
        "note": "Evening gowns and dark suits suited for lakeside gardens."
      }
    }'::jsonb,
    now() - interval '20 days',
    'aaaa0001-0000-4000-8000-000000000001'
  ),
  (
    '22222222-2222-4222-8222-222222222222',
    '{
      "hero": {
        "eyebrow": "Private Celebration",
        "headline": "Clara & Matteo",
        "dateLabel": "June 19, 2027",
        "locationLabel": "Fiesole, Tuscany"
      },
      "story": {
        "heading": "Our Story",
        "summary": "A private family celebration in the hills above Florence."
      },
      "dressCode": {
        "title": "Summer Formal",
        "note": "Lightweight formal attire for an outdoor Tuscan terrace."
      }
    }'::jsonb,
    now() - interval '5 days',
    'bbbb0001-0000-4000-8000-000000000001'
  );

-- -----------------------------------------------------------------------------
-- 6. Events
-- -----------------------------------------------------------------------------
INSERT INTO public.events (
  id, wedding_id, kind, title, description, venue_ref,
  arrival_time, starts_at, ends_at, sort_order
)
VALUES
  -- Wedding A (3 events)
  ('a1000001-0000-4000-8000-000000000001', '11111111-1111-4111-8111-111111111111', 'ceremony',  'The Ceremony',     'Lakeside vows beneath the loggia at Villa del Balbianello.', 'villa-balbianello', '2026-09-12T15:30:00+02:00', '2026-09-12T16:00:00+02:00', '2026-09-12T17:00:00+02:00', 1),
  ('a1000002-0000-4000-8000-000000000002', '11111111-1111-4111-8111-111111111111', 'reception', 'Dinner & Dancing', 'Aperitivo on the terrace followed by candlelit dinner.',     'villa-balbianello', '2026-09-12T17:15:00+02:00', '2026-09-12T18:00:00+02:00', '2026-09-13T00:30:00+02:00', 2),
  ('a1000003-0000-4000-8000-000000000003', '11111111-1111-4111-8111-111111111111', 'brunch',    'Farewell Brunch',  'Intimate family brunch by the water.',                       'grand-hotel-tremezzo', '2026-09-13T10:30:00+02:00', '2026-09-13T11:00:00+02:00', '2026-09-13T13:30:00+02:00', 3),
  -- Wedding B (2 events)
  ('b1000001-0000-4000-8000-000000000001', '22222222-2222-4222-8222-222222222222', 'ceremony',  'Hilltop Ceremony', 'Ceremony overlooking the Arno Valley.',                      'villa-san-michele', '2027-06-19T16:30:00+02:00', '2027-06-19T17:00:00+02:00', '2027-06-19T18:00:00+02:00', 1),
  ('b1000002-0000-4000-8000-000000000002', '22222222-2222-4222-8222-222222222222', 'reception', 'Tuscan Supper',    'Long-table family supper under the olive trees.',            'villa-san-michele', '2027-06-19T18:15:00+02:00', '2027-06-19T19:00:00+02:00', '2027-06-20T00:00:00+02:00', 2);

-- -----------------------------------------------------------------------------
-- 7. Meal Options (active, children-only, and deactivated options)
-- -----------------------------------------------------------------------------
INSERT INTO public.meal_options (id, wedding_id, label, description, category, children_only, active, sort_order)
VALUES
  -- Wedding A
  ('a2000001-0000-4000-8000-000000000001', '11111111-1111-4111-8111-111111111111', 'Herb-Crusted Sea Bass',    'Mediterranean sea bass with lemon fennel emulsion.', 'fish',       false, true,  1),
  ('a2000002-0000-4000-8000-000000000002', '11111111-1111-4111-8111-111111111111', 'Filet Mignon',             'Seared beef tenderloin with Barolo reduction.',      'beef',       false, true,  2),
  ('a2000003-0000-4000-8000-000000000003', '11111111-1111-4111-8111-111111111111', 'Wild Mushroom Risotto',    'Carnaroli risotto with porcini and aged parmesan.',  'vegetarian', false, true,  3),
  ('a2000004-0000-4000-8000-000000000004', '11111111-1111-4111-8111-111111111111', 'Children Pasta Pomodoro',  'Fresh handmade pasta with gentle tomato sauce.',     'kids',       true,  true,  4),
  ('a2000005-0000-4000-8000-000000000005', '11111111-1111-4111-8111-111111111111', 'Seasonal Truffle Ravioli', 'Retired seasonal test menu option.',                 'vegetarian', false, false, 5),
  -- Wedding B
  ('b2000001-0000-4000-8000-000000000001', '22222222-2222-4222-8222-222222222222', 'Bistecca alla Fiorentina', 'Chargrilled Tuscan steak with rosemary potatoes.',   'beef',       false, true,  1),
  ('b2000002-0000-4000-8000-000000000002', '22222222-2222-4222-8222-222222222222', 'Saffron Vegetable Risotto','Plant-based Tuscan risotto with seasonal greens.',   'vegan',      false, true,  2);

-- -----------------------------------------------------------------------------
-- 8. Households
-- -----------------------------------------------------------------------------
INSERT INTO public.households (id, wedding_id, name, salutation, seats_allocated, plus_one_allowed, tags)
VALUES
  -- Wedding A
  ('a3000001-0000-4000-8000-000000000001', '11111111-1111-4111-8111-111111111111', 'The Vance Family',          'Dear Richard, Claire & Leo', 3, false, ARRAY['family', 'vip']),
  ('a3000002-0000-4000-8000-000000000002', '11111111-1111-4111-8111-111111111111', 'Julian Mercer & Guest',     'Dear Julian & Guest',        2, true,  ARRAY['friends']),
  ('a3000003-0000-4000-8000-000000000003', '11111111-1111-4111-8111-111111111111', 'Eleanor Sterling',          'Dear Eleanor',               1, false, ARRAY['family']),
  ('a3000004-0000-4000-8000-000000000004', '11111111-1111-4111-8111-111111111111', 'Lucas Beaumont',            'Dear Lucas',                 2, true,  ARRAY['friends']),
  ('a3000005-0000-4000-8000-000000000005', '11111111-1111-4111-8111-111111111111', 'Sofia Lindqvist',           'Dear Sofia',                 1, false, ARRAY['colleagues']),
  -- Wedding B
  ('b3000001-0000-4000-8000-000000000001', '22222222-2222-4222-8222-222222222222', 'The Rossi Household',       'Cari Giulia & Lorenzo',      2, false, ARRAY['family']),
  ('b3000002-0000-4000-8000-000000000002', '22222222-2222-4222-8222-222222222222', 'Marco Bellini & Guest',     'Caro Marco',                 2, true,  ARRAY['friends']);

-- -----------------------------------------------------------------------------
-- 9. Guests (adults, children, plus-ones, archived guest)
-- -----------------------------------------------------------------------------
INSERT INTO public.guests (
  id, wedding_id, household_id, first_name, last_name, email,
  age_group, is_primary, plus_one_of, archived_at
)
VALUES
  -- Wedding A, Household A1 (2 adults + 1 child + 1 archived historical record)
  ('a4000001-0000-4000-8000-000000000001', '11111111-1111-4111-8111-111111111111', 'a3000001-0000-4000-8000-000000000001', 'Richard', 'Vance',     'richard.vance@example.com',    'adult', true,  NULL, NULL),
  ('a4000002-0000-4000-8000-000000000002', '11111111-1111-4111-8111-111111111111', 'a3000001-0000-4000-8000-000000000001', 'Claire',  'Vance',     'claire.vance@example.com',     'adult', false, NULL, NULL),
  ('a4000003-0000-4000-8000-000000000003', '11111111-1111-4111-8111-111111111111', 'a3000001-0000-4000-8000-000000000001', 'Leo',     'Vance',     NULL,                           'child', false, NULL, NULL),
  ('a4000099-0000-4000-8000-000000000099', '11111111-1111-4111-8111-111111111111', 'a3000001-0000-4000-8000-000000000001', 'Arthur',  'Vance-Old', NULL,                           'adult', false, NULL, now() - interval '15 days'),
  -- Wedding A, Household A2 (host + confirmed plus-one)
  ('a4000004-0000-4000-8000-000000000004', '11111111-1111-4111-8111-111111111111', 'a3000002-0000-4000-8000-000000000002', 'Julian',  'Mercer',    'julian.mercer@example.com',    'adult', true,  NULL, NULL),
  ('a4000005-0000-4000-8000-000000000005', '11111111-1111-4111-8111-111111111111', 'a3000002-0000-4000-8000-000000000002', 'Nadia',   'Chen',      NULL,                           'adult', false, 'a4000004-0000-4000-8000-000000000004', NULL),
  -- Wedding A, Household A3 (declined)
  ('a4000006-0000-4000-8000-000000000006', '11111111-1111-4111-8111-111111111111', 'a3000003-0000-4000-8000-000000000003', 'Eleanor', 'Sterling',  'eleanor.sterling@example.com', 'adult', true,  NULL, NULL),
  -- Wedding A, Household A4 (pending with plus-one allowed)
  ('a4000007-0000-4000-8000-000000000007', '11111111-1111-4111-8111-111111111111', 'a3000004-0000-4000-8000-000000000004', 'Lucas',   'Beaumont',  'lucas.beaumont@example.com',   'adult', true,  NULL, NULL),
  -- Wedding A, Household A5 (pending with expired invitation)
  ('a4000008-0000-4000-8000-000000000008', '11111111-1111-4111-8111-111111111111', 'a3000005-0000-4000-8000-000000000005', 'Sofia',   'Lindqvist', 'sofia.lindqvist@example.com',  'adult', true,  NULL, NULL),
  -- Wedding B, Household B1
  ('b4000001-0000-4000-8000-000000000001', '22222222-2222-4222-8222-222222222222', 'b3000001-0000-4000-8000-000000000001', 'Giulia',  'Rossi',     'giulia.rossi@example.com',     'adult', true,  NULL, NULL),
  ('b4000002-0000-4000-8000-000000000002', '22222222-2222-4222-8222-222222222222', 'b3000001-0000-4000-8000-000000000001', 'Lorenzo', 'Rossi',     'lorenzo.rossi@example.com',    'adult', false, NULL, NULL),
  -- Wedding B, Household B2
  ('b4000003-0000-4000-8000-000000000003', '22222222-2222-4222-8222-222222222222', 'b3000002-0000-4000-8000-000000000002', 'Marco',   'Bellini',   'marco.bellini@example.com',    'adult', true,  NULL, NULL);

-- -----------------------------------------------------------------------------
-- 10. Invitations (active, expired, and revoked+replaced; NO plaintext tokens)
-- -----------------------------------------------------------------------------
INSERT INTO public.invitations (
  id, wedding_id, household_id,
  token_hash, token_ciphertext, token_nonce, key_version,
  status, sent_at, opened_at, expires_at, revoked_at, revoked_reason, replaced_by_invitation_id
)
VALUES
  -- Active invitations for Wedding A
  ('a5000001-0000-4000-8000-000000000001', '11111111-1111-4111-8111-111111111111', 'a3000001-0000-4000-8000-000000000001',
   extensions.digest('dev-synthetic-a1-active', 'sha256'),
   decode('0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f202122232425262728', 'hex'),
   decode('a10000000000000000000001', 'hex'), 1,
   'rsvp_complete', now() - interval '14 days', now() - interval '13 days', now() + interval '180 days', NULL, NULL, NULL),

  ('a5000002-0000-4000-8000-000000000002', '11111111-1111-4111-8111-111111111111', 'a3000002-0000-4000-8000-000000000002',
   extensions.digest('dev-synthetic-a2-active', 'sha256'),
   decode('0202030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f202122232425262728', 'hex'),
   decode('a10000000000000000000002', 'hex'), 1,
   'rsvp_complete', now() - interval '14 days', now() - interval '12 days', now() + interval '180 days', NULL, NULL, NULL),

  ('a5000003-0000-4000-8000-000000000003', '11111111-1111-4111-8111-111111111111', 'a3000003-0000-4000-8000-000000000003',
   extensions.digest('dev-synthetic-a3-active', 'sha256'),
   decode('0302030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f202122232425262728', 'hex'),
   decode('a10000000000000000000003', 'hex'), 1,
   'declined', now() - interval '14 days', now() - interval '11 days', now() + interval '180 days', NULL, NULL, NULL),

  ('a5000004-0000-4000-8000-000000000004', '11111111-1111-4111-8111-111111111111', 'a3000004-0000-4000-8000-000000000004',
   extensions.digest('dev-synthetic-a4-active', 'sha256'),
   decode('0402030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f202122232425262728', 'hex'),
   decode('a10000000000000000000004', 'hex'), 1,
   'opened', now() - interval '10 days', now() - interval '9 days', now() + interval '180 days', NULL, NULL, NULL),

  -- Expired invitation for Household A5
  ('a5000005-0000-4000-8000-000000000005', '11111111-1111-4111-8111-111111111111', 'a3000005-0000-4000-8000-000000000005',
   extensions.digest('dev-synthetic-a5-expired', 'sha256'),
   decode('0502030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f202122232425262728', 'hex'),
   decode('a10000000000000000000005', 'hex'), 1,
   'sent', now() - interval '60 days', NULL, now() - interval '7 days', NULL, NULL, NULL),

  -- Revoked + replaced historical invitation for Household A1
  ('a5000099-0000-4000-8000-000000000099', '11111111-1111-4111-8111-111111111111', 'a3000001-0000-4000-8000-000000000001',
   extensions.digest('dev-synthetic-a1-revoked', 'sha256'),
   decode('9902030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f202122232425262728', 'hex'),
   decode('a10000000000000000000099', 'hex'), 1,
   'sent', now() - interval '30 days', NULL, now() + interval '150 days', now() - interval '14 days', 'Rotated invitation credential', 'a5000001-0000-4000-8000-000000000001'),

  -- Wedding B invitations
  ('b5000001-0000-4000-8000-000000000001', '22222222-2222-4222-8222-222222222222', 'b3000001-0000-4000-8000-000000000001',
   extensions.digest('dev-synthetic-b1-active', 'sha256'),
   decode('b102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f202122232425262728', 'hex'),
   decode('b10000000000000000000001', 'hex'), 1,
   'rsvp_complete', now() - interval '8 days', now() - interval '7 days', now() + interval '180 days', NULL, NULL, NULL),

  ('b5000002-0000-4000-8000-000000000002', '22222222-2222-4222-8222-222222222222', 'b3000002-0000-4000-8000-000000000002',
   extensions.digest('dev-synthetic-b2-active', 'sha256'),
   decode('b202030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f202122232425262728', 'hex'),
   decode('b10000000000000000000002', 'hex'), 1,
   'sent', now() - interval '6 days', NULL, now() + interval '180 days', NULL, NULL, NULL);

-- -----------------------------------------------------------------------------
-- 11. Event Invitations (note A2 is NOT invited to Brunch A1000003)
-- -----------------------------------------------------------------------------
INSERT INTO public.event_invitations (wedding_id, household_id, event_id)
VALUES
  -- Wedding A
  ('11111111-1111-4111-8111-111111111111', 'a3000001-0000-4000-8000-000000000001', 'a1000001-0000-4000-8000-000000000001'),
  ('11111111-1111-4111-8111-111111111111', 'a3000001-0000-4000-8000-000000000001', 'a1000002-0000-4000-8000-000000000002'),
  ('11111111-1111-4111-8111-111111111111', 'a3000001-0000-4000-8000-000000000001', 'a1000003-0000-4000-8000-000000000003'),
  ('11111111-1111-4111-8111-111111111111', 'a3000002-0000-4000-8000-000000000002', 'a1000001-0000-4000-8000-000000000001'),
  ('11111111-1111-4111-8111-111111111111', 'a3000002-0000-4000-8000-000000000002', 'a1000002-0000-4000-8000-000000000002'),
  ('11111111-1111-4111-8111-111111111111', 'a3000003-0000-4000-8000-000000000003', 'a1000001-0000-4000-8000-000000000001'),
  ('11111111-1111-4111-8111-111111111111', 'a3000003-0000-4000-8000-000000000003', 'a1000002-0000-4000-8000-000000000002'),
  ('11111111-1111-4111-8111-111111111111', 'a3000004-0000-4000-8000-000000000004', 'a1000001-0000-4000-8000-000000000001'),
  ('11111111-1111-4111-8111-111111111111', 'a3000004-0000-4000-8000-000000000004', 'a1000002-0000-4000-8000-000000000002'),
  ('11111111-1111-4111-8111-111111111111', 'a3000005-0000-4000-8000-000000000005', 'a1000001-0000-4000-8000-000000000001'),
  ('11111111-1111-4111-8111-111111111111', 'a3000005-0000-4000-8000-000000000005', 'a1000002-0000-4000-8000-000000000002'),
  -- Wedding B
  ('22222222-2222-4222-8222-222222222222', 'b3000001-0000-4000-8000-000000000001', 'b1000001-0000-4000-8000-000000000001'),
  ('22222222-2222-4222-8222-222222222222', 'b3000001-0000-4000-8000-000000000001', 'b1000002-0000-4000-8000-000000000002'),
  ('22222222-2222-4222-8222-222222222222', 'b3000002-0000-4000-8000-000000000002', 'b1000001-0000-4000-8000-000000000001'),
  ('22222222-2222-4222-8222-222222222222', 'b3000002-0000-4000-8000-000000000002', 'b1000002-0000-4000-8000-000000000002');

-- -----------------------------------------------------------------------------
-- 12. RSVPs (confirmed attending, confirmed plus-one, declined, pending)
-- -----------------------------------------------------------------------------
INSERT INTO public.rsvps (
  id, wedding_id, household_id, invitation_id, event_id, guest_id,
  status, dietary_restrictions, updated_by_actor
)
VALUES
  -- Wedding A, Household A1 (attending reception)
  ('a6000001-0000-4000-8000-000000000001', '11111111-1111-4111-8111-111111111111', 'a3000001-0000-4000-8000-000000000001', 'a5000001-0000-4000-8000-000000000001', 'a1000002-0000-4000-8000-000000000002', 'a4000001-0000-4000-8000-000000000001', 'attending', NULL,           'guest'),
  ('a6000002-0000-4000-8000-000000000002', '11111111-1111-4111-8111-111111111111', 'a3000001-0000-4000-8000-000000000001', 'a5000001-0000-4000-8000-000000000001', 'a1000002-0000-4000-8000-000000000002', 'a4000002-0000-4000-8000-000000000002', 'attending', 'Gluten-free',  'guest'),
  ('a6000003-0000-4000-8000-000000000003', '11111111-1111-4111-8111-111111111111', 'a3000001-0000-4000-8000-000000000001', 'a5000001-0000-4000-8000-000000000001', 'a1000002-0000-4000-8000-000000000002', 'a4000003-0000-4000-8000-000000000003', 'attending', 'No peanuts',   'guest'),
  -- Wedding A, Household A2 (host + confirmed plus-one attending reception)
  ('a6000004-0000-4000-8000-000000000004', '11111111-1111-4111-8111-111111111111', 'a3000002-0000-4000-8000-000000000002', 'a5000002-0000-4000-8000-000000000002', 'a1000002-0000-4000-8000-000000000002', 'a4000004-0000-4000-8000-000000000004', 'attending', NULL,           'guest'),
  ('a6000005-0000-4000-8000-000000000005', '11111111-1111-4111-8111-111111111111', 'a3000002-0000-4000-8000-000000000002', 'a5000002-0000-4000-8000-000000000002', 'a1000002-0000-4000-8000-000000000002', 'a4000005-0000-4000-8000-000000000005', 'attending', 'Vegetarian',   'guest'),
  -- Wedding A, Household A3 (declined)
  ('a6000006-0000-4000-8000-000000000006', '11111111-1111-4111-8111-111111111111', 'a3000003-0000-4000-8000-000000000003', 'a5000003-0000-4000-8000-000000000003', 'a1000002-0000-4000-8000-000000000002', 'a4000006-0000-4000-8000-000000000006', 'declined',  NULL,           'guest'),
  -- Wedding A, Household A4 (pending)
  ('a6000007-0000-4000-8000-000000000007', '11111111-1111-4111-8111-111111111111', 'a3000004-0000-4000-8000-000000000004', 'a5000004-0000-4000-8000-000000000004', 'a1000002-0000-4000-8000-000000000002', 'a4000007-0000-4000-8000-000000000007', 'pending',   NULL,           'system'),
  -- Wedding B, Household B1 (attending)
  ('b6000001-0000-4000-8000-000000000001', '22222222-2222-4222-8222-222222222222', 'b3000001-0000-4000-8000-000000000001', 'b5000001-0000-4000-8000-000000000001', 'b1000002-0000-4000-8000-000000000002', 'b4000001-0000-4000-8000-000000000001', 'attending', NULL,           'guest'),
  ('b6000002-0000-4000-8000-000000000002', '22222222-2222-4222-8222-222222222222', 'b3000001-0000-4000-8000-000000000001', 'b5000001-0000-4000-8000-000000000001', 'b1000002-0000-4000-8000-000000000002', 'b4000002-0000-4000-8000-000000000002', 'attending', 'Dairy-free',   'guest');

-- -----------------------------------------------------------------------------
-- 13. Meal Selections
-- -----------------------------------------------------------------------------
INSERT INTO public.meal_selections (id, wedding_id, rsvp_id, guest_id, meal_option_id, dietary_notes)
VALUES
  -- Wedding A
  ('a7000001-0000-4000-8000-000000000001', '11111111-1111-4111-8111-111111111111', 'a6000001-0000-4000-8000-000000000001', 'a4000001-0000-4000-8000-000000000001', 'a2000002-0000-4000-8000-000000000002', NULL),
  ('a7000002-0000-4000-8000-000000000002', '11111111-1111-4111-8111-111111111111', 'a6000002-0000-4000-8000-000000000002', 'a4000002-0000-4000-8000-000000000002', 'a2000001-0000-4000-8000-000000000001', 'Gluten-free preparation'),
  ('a7000003-0000-4000-8000-000000000003', '11111111-1111-4111-8111-111111111111', 'a6000003-0000-4000-8000-000000000003', 'a4000003-0000-4000-8000-000000000003', 'a2000004-0000-4000-8000-000000000004', 'Strict peanut allergy'),
  ('a7000004-0000-4000-8000-000000000004', '11111111-1111-4111-8111-111111111111', 'a6000004-0000-4000-8000-000000000004', 'a4000004-0000-4000-8000-000000000004', 'a2000002-0000-4000-8000-000000000002', NULL),
  ('a7000005-0000-4000-8000-000000000005', '11111111-1111-4111-8111-111111111111', 'a6000005-0000-4000-8000-000000000005', 'a4000005-0000-4000-8000-000000000005', 'a2000003-0000-4000-8000-000000000003', NULL),
  -- Wedding B
  ('b7000001-0000-4000-8000-000000000001', '22222222-2222-4222-8222-222222222222', 'b6000001-0000-4000-8000-000000000001', 'b4000001-0000-4000-8000-000000000001', 'b2000001-0000-4000-8000-000000000001', NULL),
  ('b7000002-0000-4000-8000-000000000002', '22222222-2222-4222-8222-222222222222', 'b6000002-0000-4000-8000-000000000002', 'b4000002-0000-4000-8000-000000000002', 'b2000002-0000-4000-8000-000000000002', 'Dairy-free');

-- -----------------------------------------------------------------------------
-- 14. Seating Tables & Assignments
-- -----------------------------------------------------------------------------
INSERT INTO public.seating_tables (id, wedding_id, name, capacity, shape, notes)
VALUES
  ('a8000001-0000-4000-8000-000000000001', '11111111-1111-4111-8111-111111111111', 'Lakeview Table 1', 8,  'round', 'Family table overlooking the water'),
  ('a8000002-0000-4000-8000-000000000002', '11111111-1111-4111-8111-111111111111', 'Garden Table 2',   10, 'long',  'Friends table beneath the cypress trees'),
  ('b8000001-0000-4000-8000-000000000001', '22222222-2222-4222-8222-222222222222', 'Olive Terrace 1',  12, 'long',  'Main Tuscan family table');

INSERT INTO public.seating_assignments (id, wedding_id, table_id, guest_id, seat_number, assigned_by)
VALUES
  ('a9000001-0000-4000-8000-000000000001', '11111111-1111-4111-8111-111111111111', 'a8000001-0000-4000-8000-000000000001', 'a4000001-0000-4000-8000-000000000001', 1, 'aaaa0003-0000-4000-8000-000000000003'),
  ('a9000002-0000-4000-8000-000000000002', '11111111-1111-4111-8111-111111111111', 'a8000001-0000-4000-8000-000000000001', 'a4000002-0000-4000-8000-000000000002', 2, 'aaaa0003-0000-4000-8000-000000000003'),
  ('a9000003-0000-4000-8000-000000000003', '11111111-1111-4111-8111-111111111111', 'a8000002-0000-4000-8000-000000000002', 'a4000004-0000-4000-8000-000000000004', 1, 'aaaa0003-0000-4000-8000-000000000003'),
  ('b9000001-0000-4000-8000-000000000001', '22222222-2222-4222-8222-222222222222', 'b8000001-0000-4000-8000-000000000001', 'b4000001-0000-4000-8000-000000000001', 1, 'bbbb0001-0000-4000-8000-000000000001');

-- -----------------------------------------------------------------------------
-- 15. Song Requests & Guest Messages
-- -----------------------------------------------------------------------------
INSERT INTO public.song_requests (id, wedding_id, household_id, requested_by, title, artist)
VALUES
  ('aa000001-0000-4000-8000-000000000001', '11111111-1111-4111-8111-111111111111', 'a3000001-0000-4000-8000-000000000001', 'The Vance Family',      'Volare',       'Domenico Modugno'),
  ('aa000002-0000-4000-8000-000000000002', '11111111-1111-4111-8111-111111111111', 'a3000002-0000-4000-8000-000000000002', 'Julian Mercer & Guest', 'La Vie En Rose','Edith Piaf'),
  ('ba000001-0000-4000-8000-000000000001', '22222222-2222-4222-8222-222222222222', 'b3000001-0000-4000-8000-000000000001', 'The Rossi Household',   'Azzurro',      'Adriano Celentano');

INSERT INTO public.guest_messages (id, wedding_id, household_id, author_name, body)
VALUES
  ('ab000001-0000-4000-8000-000000000001', '11111111-1111-4111-8111-111111111111', 'a3000001-0000-4000-8000-000000000001', 'Richard & Claire Vance', 'We cannot wait to celebrate with you both at Lake Como.'),
  ('ab000002-0000-4000-8000-000000000002', '11111111-1111-4111-8111-111111111111', 'a3000003-0000-4000-8000-000000000003', 'Eleanor Sterling',       'Sending all our love from afar — wishing you a joyful weekend.'),
  ('bb000001-0000-4000-8000-000000000001', '22222222-2222-4222-8222-222222222222', 'b3000001-0000-4000-8000-000000000001', 'Giulia & Lorenzo Rossi', 'Felicissimi di festeggiare con voi a Fiesole.');

-- -----------------------------------------------------------------------------
-- 16. Email Templates, Deliveries, Import Jobs & Audit Logs
-- -----------------------------------------------------------------------------
INSERT INTO public.email_templates (id, wedding_id, kind, subject_template, body_template, updated_by)
VALUES
  ('ac000001-0000-4000-8000-000000000001', '11111111-1111-4111-8111-111111111111', 'invitation',    'You are invited — Alexander & Isabelle', 'Dear {{salutation}}, we would be honored to celebrate with you at Lake Como.', 'aaaa0001-0000-4000-8000-000000000001'),
  ('ac000002-0000-4000-8000-000000000002', '11111111-1111-4111-8111-111111111111', 'rsvp_deadline', 'RSVP Reminder — Alexander & Isabelle',   'Dear {{salutation}}, please share your reply before August 1, 2026.',          'aaaa0003-0000-4000-8000-000000000003'),
  ('bc000001-0000-4000-8000-000000000001', '22222222-2222-4222-8222-222222222222', 'invitation',    'Private Invitation — Clara & Matteo',    'Dear {{salutation}}, join us in Fiesole on June 19, 2027.',                    'bbbb0001-0000-4000-8000-000000000001');

INSERT INTO public.email_deliveries (
  id, wedding_id, household_id, invitation_id, kind, subject,
  recipient_email, reply_to_email, provider_message_id, status, sent_at, delivered_at, created_by
)
VALUES
  ('ad000001-0000-4000-8000-000000000001', '11111111-1111-4111-8111-111111111111', 'a3000001-0000-4000-8000-000000000001', 'a5000001-0000-4000-8000-000000000001', 'invitation', 'You are invited — Alexander & Isabelle', 'richard.vance@example.com', 'rsvp-alexander-isabelle@example.invalid', 'dev-resend-a1', 'delivered', now() - interval '14 days', now() - interval '14 days', 'aaaa0001-0000-4000-8000-000000000001'),
  ('bd000001-0000-4000-8000-000000000001', '22222222-2222-4222-8222-222222222222', 'b3000001-0000-4000-8000-000000000001', 'b5000001-0000-4000-8000-000000000001', 'invitation', 'Private Invitation — Clara & Matteo',    'giulia.rossi@example.com',  'rsvp-clara-matteo@example.invalid',       'dev-resend-b1', 'delivered', now() - interval '8 days',  now() - interval '8 days',  'bbbb0001-0000-4000-8000-000000000001');

INSERT INTO public.import_jobs (
  id, wedding_id, job_kind, file_name, status,
  rows_submitted, households_created, guests_created, created_by, completed_at
)
VALUES
  ('ae000001-0000-4000-8000-000000000001', '11111111-1111-4111-8111-111111111111', 'guest_import', 'lake_como_guests_fictional.csv', 'completed', 9, 5, 9, 'aaaa0003-0000-4000-8000-000000000003', now() - interval '20 days'),
  ('be000001-0000-4000-8000-000000000001', '22222222-2222-4222-8222-222222222222', 'guest_import', 'florence_guests_fictional.csv',  'completed', 3, 2, 3, 'bbbb0001-0000-4000-8000-000000000001', now() - interval '10 days');

INSERT INTO public.audit_logs (
  id, wedding_id, event_type, actor_kind, actor_id, actor_name,
  household_id, invitation_id, summary, metadata
)
VALUES
  ('af000001-0000-4000-8000-000000000001', '11111111-1111-4111-8111-111111111111', 'rsvp.submitted',     'guest', NULL, 'Richard Vance',  'a3000001-0000-4000-8000-000000000001', 'a5000001-0000-4000-8000-000000000001', 'Submitted RSVP for The Vance Family (3 attending)', '{"attending":3}'::jsonb),
  ('af000002-0000-4000-8000-000000000002', '11111111-1111-4111-8111-111111111111', 'invitation.rotated', 'user',  'aaaa0001-0000-4000-8000-000000000001', 'Alexander Vance', 'a3000001-0000-4000-8000-000000000001', 'a5000001-0000-4000-8000-000000000001', 'Rotated invitation token for The Vance Family', '{"replaced":"a5000099-0000-4000-8000-000000000099"}'::jsonb),
  ('bf000001-0000-4000-8000-000000000001', '22222222-2222-4222-8222-222222222222', 'rsvp.submitted',     'guest', NULL, 'Giulia Rossi',   'b3000001-0000-4000-8000-000000000001', 'b5000001-0000-4000-8000-000000000001', 'Submitted RSVP for The Rossi Household (2 attending)', '{"attending":2}'::jsonb);

COMMIT;
