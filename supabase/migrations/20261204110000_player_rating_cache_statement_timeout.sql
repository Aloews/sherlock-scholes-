-- Give the atomic rating-cache refresh a bounded execution budget of its own.
-- The Supabase REST authenticator role has statement_timeout=8s; production
-- pg_stat_statements showed this function at 5.6s mean / 7.89s max under load.
-- The function only rewrites the small aggregate cache (not source match rows).
-- No refresh is executed by this migration.

CREATE OR REPLACE FUNCTION public.refresh_player_rating_cache()
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET statement_timeout TO '30s'
SET work_mem TO '64MB'
AS $function$
DECLARE
  n integer;
BEGIN
  -- Keep the full refresh atomic while satisfying safe-delete guards.
  -- card_id is NOT NULL for every row in player_rating_cache.
  DELETE FROM public.player_rating_cache
   WHERE card_id IS NOT NULL;

  INSERT INTO public.player_rating_cache
    (days, card_id, matches, minutes, goals, assists)
  SELECT w.days, d.card_id,
         count(*)::int,
         sum(coalesce(d.minutes, 0))::int,
         sum(coalesce(d.goals, 0))::int,
         sum(coalesce(d.assists, 0))::int
    FROM (VALUES (7::smallint), (30::smallint), (365::smallint)) AS w(days)
    JOIN public.player_match_days d
      ON d.match_date >= current_date - w.days
     AND d.match_date <= current_date
   GROUP BY w.days, d.card_id
  HAVING sum(coalesce(d.goals, 0)) + sum(coalesce(d.assists, 0)) > 0;

  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN 'строк: ' || n;
END;
$function$;

REVOKE ALL ON FUNCTION public.refresh_player_rating_cache() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.refresh_player_rating_cache() TO service_role;
