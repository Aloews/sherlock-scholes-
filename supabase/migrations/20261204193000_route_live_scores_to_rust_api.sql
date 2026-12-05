-- Preserve the existing five-minute pg_cron schedule and its Vault bearer.
-- This changes only the destination; the same Rust handler calls the same two
-- SECURITY DEFINER database functions and writes only matched existing fixtures.
create or replace function public.fetch_espn_scores()
returns bigint
language plpgsql
security definer
set search_path to 'public', 'extensions'
as $function$
declare
  v_key text;
  v_id  bigint;
  v_leagues integer;
begin
  -- Night-time empty windows remain a no-op.
  select count(*) into v_leagues from public.espn_leagues_in_play();
  if v_leagues = 0 then
    return null;
  end if;

  select decrypted_secret into v_key
    from vault.decrypted_secrets
   where name = 'fixtures_invoke_key';

  if v_key is null then
    raise warning 'fetch_espn_scores: vault secret fixtures_invoke_key is missing';
    return null;
  end if;

  select net.http_post(
    url := 'https://sherlock-scholes.vercel.app/api/v1/collectors/espn/live-scores',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || v_key
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 60000
  ) into v_id;

  return v_id;
end;
$function$;

comment on function public.fetch_espn_scores() is
  'Invokes the unified Rust Sherlock API using the pre-existing Vault credential. Cron cadence is unchanged.';
