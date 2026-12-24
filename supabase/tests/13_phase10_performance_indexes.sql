BEGIN;

SELECT plan(8);

-- 1-4. Verify all four Phase 10 performance indexes from Migration 015 exist on public schema.
SELECT ok(
  EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname = 'public' AND tablename = 'guests' AND indexname = 'guests_wedding_active_name_idx'
  ),
  'Migration 015 creates partial composite index guests_wedding_active_name_idx'
);

SELECT ok(
  EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname = 'public' AND tablename = 'rsvps' AND indexname = 'rsvps_wedding_guest_status_idx'
  ),
  'Migration 015 creates composite index rsvps_wedding_guest_status_idx'
);

SELECT ok(
  EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname = 'public' AND tablename = 'rsvps' AND indexname = 'rsvps_wedding_updated_desc_idx'
  ),
  'Migration 015 creates composite index rsvps_wedding_updated_desc_idx'
);

SELECT ok(
  EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname = 'public' AND tablename = 'seating_assignments' AND indexname = 'seating_assignments_wedding_table_guest_idx'
  ),
  'Migration 015 creates covering index seating_assignments_wedding_table_guest_idx'
);

-- 5-7. Confirm FORCE ROW LEVEL SECURITY remains strictly enabled on indexed tables.
SELECT ok(
  (SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid = 'public.guests'::regclass),
  'FORCE ROW LEVEL SECURITY remains enabled on public.guests after Migration 015'
);

SELECT ok(
  (SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid = 'public.rsvps'::regclass),
  'FORCE ROW LEVEL SECURITY remains enabled on public.rsvps after Migration 015'
);

SELECT ok(
  (SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid = 'public.seating_assignments'::regclass),
  'FORCE ROW LEVEL SECURITY remains enabled on public.seating_assignments after Migration 015'
);

-- 8. Confirm anon role still has ZERO direct SELECT privilege on public.guests.
SELECT ok(
  NOT has_table_privilege('anon', 'public.guests', 'SELECT'),
  'anon role retains zero direct SELECT access on public.guests'
);

SELECT * FROM finish();
ROLLBACK;
