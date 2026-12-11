-- Route the existing national-team ESPN pg_cron jobs through the unified
-- Rust API. The two existing cron schedules and their Vault secret are kept.
-- No new schedule is created here.
--
-- The source tables/RPCs are installed by the existing Supabase migrations
-- national_fixtures.sql and schedule_national_fixtures.sql. In a standalone
-- Football Dynasty PostgreSQL test database those Supabase-owned objects may
-- not exist, so grants are conditional; production already has all of them.

DO $national_rust_grants$
BEGIN
  IF to_regprocedure('public.verify_fixtures_invoke_key(text)') IS NULL THEN
    RAISE EXCEPTION 'verify_fixtures_invoke_key(text) must be installed before the national Rust collector';
  END IF;

  IF to_regprocedure('public.espn_national_leagues()') IS NOT NULL THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.espn_national_leagues() TO fd_runtime';
  END IF;
  IF to_regprocedure('public.national_leagues_in_play()') IS NOT NULL THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.national_leagues_in_play() TO fd_runtime';
  END IF;
  IF to_regprocedure('public.apply_espn_fixtures(jsonb)') IS NOT NULL THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.apply_espn_fixtures(jsonb) TO fd_runtime';
  END IF;
END;
$national_rust_grants$;

-- Same caller contract as the old Edge Function: pg_cron invokes this
-- SECURITY DEFINER function, which retrieves the bearer from Vault and
-- dispatches the selected mode. Only the destination changes from Edge to
-- the Rust route; schedules, request body, auth secret and timeout are fixed.
CREATE OR REPLACE FUNCTION public.fetch_national_fixtures(p_mode text DEFAULT 'calendar')
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $function$
DECLARE
  v_key text;
  v_id bigint;
  v_leagues integer;
BEGIN
  IF p_mode NOT IN ('calendar', 'scores') THEN
    RAISE EXCEPTION 'fetch_national_fixtures: unknown mode %', p_mode;
  END IF;

  IF p_mode = 'scores' THEN
    SELECT count(*) INTO v_leagues
      FROM public.national_leagues_in_play();
    IF v_leagues = 0 THEN
      RETURN NULL;
    END IF;
  END IF;

  SELECT decrypted_secret INTO v_key
    FROM vault.decrypted_secrets
   WHERE name = 'fixtures_invoke_key';

  IF v_key IS NULL THEN
    RAISE WARNING 'fetch_national_fixtures: Vault secret fixtures_invoke_key is missing';
    RETURN NULL;
  END IF;

  SELECT net.http_post(
    url := 'https://sherlock-scholes.vercel.app/api/v1/collectors/espn/national-fixtures',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || v_key
    ),
    body := jsonb_build_object('mode', p_mode),
    timeout_milliseconds := 150000
  ) INTO v_id;

  RETURN v_id;
END;
$function$;

COMMENT ON FUNCTION public.fetch_national_fixtures(text) IS
  'Invokes the unified Rust Sherlock API with the existing Vault bearer. Existing national fixture cron cadence and modes are unchanged.';

-- PUBLIC is always revoked. Supabase adds these three built-in roles,
-- while isolated Rust/E2E PostgreSQL databases intentionally do not.
REVOKE ALL ON FUNCTION public.fetch_national_fixtures(text) FROM PUBLIC;
DO $national_dispatch_acl$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON FUNCTION public.fetch_national_fixtures(text) FROM anon';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    EXECUTE 'REVOKE ALL ON FUNCTION public.fetch_national_fixtures(text) FROM authenticated';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.fetch_national_fixtures(text) TO service_role';
  END IF;
END;
$national_dispatch_acl$;
