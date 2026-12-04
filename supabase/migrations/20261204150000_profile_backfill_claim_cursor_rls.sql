-- The cursor is an internal coordination table, not a client-facing resource.
-- Direct table privileges stay revoked for every API/runtime role. The claim RPC
-- is SECURITY DEFINER owned by postgres and is executable only by service_role.
-- RLS is enabled as defense in depth; no client policy is intentionally created.
BEGIN;

REVOKE ALL ON TABLE public.profile_backfill_claim_cursor
  FROM PUBLIC, anon, authenticated, service_role;

ALTER TABLE public.profile_backfill_claim_cursor
  ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON FUNCTION public.claim_profile_backfill_jobs(integer, integer)
  FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.claim_profile_backfill_jobs(integer, integer)
  TO service_role;

COMMIT;
