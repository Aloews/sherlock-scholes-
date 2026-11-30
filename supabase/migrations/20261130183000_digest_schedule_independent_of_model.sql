-- Feed ingestion must not depend on a hosted-model budget.
-- The Edge Function now only collects source-backed RSS/ESPN/YouTube rows.
-- A separate GitHub Actions worker performs all enrichment with local Ollama.

create or replace function public.fetch_football_digest()
returns bigint
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_key text;
  v_id bigint;
begin
  select decrypted_secret into v_key
    from vault.decrypted_secrets
   where name = 'fixtures_invoke_key';

  if v_key is null then
    raise warning 'fetch_football_digest: vault secret fixtures_invoke_key is missing';
    return null;
  end if;

  select net.http_post(
    url := 'https://konoavrduynecxblqfvq.supabase.co/functions/v1/football-digest',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || v_key
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 40000
  ) into v_id;

  return v_id;
end;
$$;

revoke all on function public.fetch_football_digest() from public, anon, authenticated;
grant execute on function public.fetch_football_digest() to service_role;
