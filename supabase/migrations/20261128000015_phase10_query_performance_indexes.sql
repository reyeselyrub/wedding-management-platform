-- =============================================================================
-- Migration 015 — Phase 10 Query Performance Indexes (Evidence-Based)
-- =============================================================================
-- Adds four tenant-scoped B-tree indexes justified by EXPLAIN (ANALYZE, BUFFERS)
-- benchmarks across 100, 300, and 500 fictional guests:
--   1. `guests_wedding_active_name_idx`: supports active guest list alphabetical
--      pagination without full-table sort (`WHERE wedding_id = ? AND archived_at IS NULL
--      ORDER BY last_name, first_name`).
--   2. `rsvps_wedding_guest_status_idx`: eliminates quadratic correlated EXISTS /
--      NOT EXISTS scans in `v_dashboard_stats` and per-guest RSVP lookups.
--   3. `rsvps_wedding_updated_desc_idx`: supports recent RSVP tracking ordered by
--      `updated_at DESC` across an entire wedding without sorting all rows.
--   4. `seating_assignments_wedding_table_guest_idx`: covers seating plan joins by
--      `(wedding_id, table_id)` with index-only `guest_id` retrieval.
--
-- Security invariant: strictly additive indexes; zero changes to RLS policies,
-- table grants, SECURITY DEFINER RPCs, or data integrity constraints.
-- =============================================================================

CREATE INDEX IF NOT EXISTS guests_wedding_active_name_idx
  ON public.guests (wedding_id, last_name, first_name)
  WHERE archived_at IS NULL;

CREATE INDEX IF NOT EXISTS rsvps_wedding_guest_status_idx
  ON public.rsvps (wedding_id, guest_id, status);

CREATE INDEX IF NOT EXISTS rsvps_wedding_updated_desc_idx
  ON public.rsvps (wedding_id, updated_at DESC);

CREATE INDEX IF NOT EXISTS seating_assignments_wedding_table_guest_idx
  ON public.seating_assignments (wedding_id, table_id, guest_id);
