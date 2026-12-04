-- The five-minute pg_cron live-score invoker reuses its existing Vault secret.
-- Rust validates a boolean only; the secret itself never leaves Supabase Vault.
create or replace function public.verify_fixtures_invoke_key(p_key text)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_valid boolean := false;
begin
  if p_key is null or length(p_key) < 32 or length(p_key) > 8192 then
    return false;
  end if;

  if to_regclass('vault.decrypted_secrets') is null then
    return false;
  end if;

  execute
    'select exists (
       select 1
         from vault.decrypted_secrets
        where name = $1
          and decrypted_secret = $2
     )'
    into v_valid
    using 'fixtures_invoke_key', p_key;

  return coalesce(v_valid, false);
end;
$function$;

comment on function public.verify_fixtures_invoke_key(text) is
  'Boolean-only validation of the existing pg_cron live-score bearer secret against Vault. Never returns the secret.';

revoke all on function public.verify_fixtures_invoke_key(text) from public;
grant execute on function public.verify_fixtures_invoke_key(text) to fd_runtime;
do $grants$
begin
  if to_regprocedure('public.espn_leagues_in_play()') is not null then
    execute 'grant execute on function public.espn_leagues_in_play() to fd_runtime';
  end if;
  if to_regprocedure('public.apply_espn_scores(jsonb)') is not null then
    execute 'grant execute on function public.apply_espn_scores(jsonb) to fd_runtime';
  end if;
end;
$grants$;
