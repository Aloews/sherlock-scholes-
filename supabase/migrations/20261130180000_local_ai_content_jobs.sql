-- Local-only AI work queue for digest enrichment and Smart Deck selection.
-- Inference runs on the repository's self-hosted-in-the-job Ollama runner; no
-- paid model API key is required. Only service_role can see or mutate jobs.

create table if not exists public.local_ai_jobs (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in (
    'smart_deck_build',
    'digest_summary',
    'digest_news_summary',
    'digest_clip_title',
    'smart_deck_editorial'
  )),
  owner_telegram_id bigint references public.players(id) on delete cascade,
  dedupe_key text,
  payload jsonb not null default '{}'::jsonb,
  result jsonb,
  status text not null default 'queued'
    check (status in ('queued', 'running', 'completed', 'failed')),
  attempt_count smallint not null default 0 check (attempt_count between 0 and 5),
  max_attempts smallint not null default 3 check (max_attempts between 1 and 5),
  error_code text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  started_at timestamptz,
  completed_at timestamptz
);

create index if not exists local_ai_jobs_queue_idx
  on public.local_ai_jobs (status, created_at)
  where status in ('queued', 'running');

create unique index if not exists local_ai_jobs_dedupe_key_uidx
  on public.local_ai_jobs (dedupe_key)
  where dedupe_key is not null;

alter table public.local_ai_jobs enable row level security;
revoke all on public.local_ai_jobs from public, anon, authenticated;
grant select, insert, update, delete on public.local_ai_jobs to service_role;

create or replace function public.enqueue_local_ai_job(
  p_kind text,
  p_payload jsonb,
  p_owner_telegram_id bigint default null,
  p_dedupe_key text default null
)
returns uuid
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_id uuid;
  v_status text;
begin
  if p_kind not in (
    'smart_deck_build', 'digest_summary', 'digest_news_summary',
    'digest_clip_title', 'smart_deck_editorial'
  ) then
    raise exception 'unsupported_local_ai_job_kind';
  end if;

  if p_dedupe_key is not null then
    perform pg_advisory_xact_lock(hashtextextended(p_dedupe_key, 0));
    select id, status into v_id, v_status
      from public.local_ai_jobs
     where dedupe_key = p_dedupe_key
     for update;
    if found then
      if v_status = 'failed' then
        update public.local_ai_jobs
           set status = 'queued',
               payload = p_payload,
               result = null,
               attempt_count = 0,
               error_code = null,
               started_at = null,
               completed_at = null,
               updated_at = now()
         where id = v_id;
      end if;
      return v_id;
    end if;
  end if;

  insert into public.local_ai_jobs (
    kind, owner_telegram_id, dedupe_key, payload
  )
  values (p_kind, p_owner_telegram_id, p_dedupe_key, coalesce(p_payload, '{}'::jsonb))
  returning id into v_id;

  return v_id;
end;
$$;

create or replace function public.claim_local_ai_job()
returns table (
  id uuid,
  kind text,
  owner_telegram_id bigint,
  payload jsonb,
  attempt_count smallint
)
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  -- Keep the queue bounded; finished dedupe records are useful for 30 days.
  delete from public.local_ai_jobs as old
   where old.status in ('completed', 'failed')
     and old.created_at < now() - interval '30 days';

  update public.local_ai_jobs as expired
     set status = case
           when expired.attempt_count >= expired.max_attempts then 'failed'
           else 'queued'
         end,
         error_code = case
           when expired.attempt_count >= expired.max_attempts then 'worker_lease_expired'
           else expired.error_code
         end,
         started_at = null,
         completed_at = case
           when expired.attempt_count >= expired.max_attempts then now()
           else null
         end,
         updated_at = now()
   where expired.status = 'running'
     and expired.started_at < now() - interval '20 minutes';

  return query
  with candidate as (
    select queued.id
      from public.local_ai_jobs as queued
     where queued.status = 'queued'
       and queued.attempt_count < queued.max_attempts
     order by
       case queued.kind
         when 'smart_deck_build' then 0
         when 'digest_summary' then 1
         when 'smart_deck_editorial' then 2
         when 'digest_news_summary' then 3
         else 4
       end,
       queued.created_at
     for update skip locked
     limit 1
  )
  update public.local_ai_jobs as claimed
     set status = 'running',
         attempt_count = claimed.attempt_count + 1,
         started_at = now(),
         updated_at = now()
    from candidate
   where claimed.id = candidate.id
  returning claimed.id, claimed.kind, claimed.owner_telegram_id,
            claimed.payload, claimed.attempt_count;
end;
$$;

create or replace function public.complete_local_ai_job(
  p_job_id uuid,
  p_result jsonb
)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_count integer;
begin
  update public.local_ai_jobs
     set status = 'completed',
         result = coalesce(p_result, '{}'::jsonb),
         error_code = null,
         completed_at = now(),
         updated_at = now()
   where id = p_job_id and status = 'running';
  get diagnostics v_count = row_count;
  return v_count = 1;
end;
$$;

create or replace function public.fail_local_ai_job(
  p_job_id uuid,
  p_error_code text
)
returns text
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_status text;
begin
  update public.local_ai_jobs
     set status = case when attempt_count >= max_attempts then 'failed' else 'queued' end,
         error_code = left(coalesce(p_error_code, 'local_model_failed'), 80),
         completed_at = case when attempt_count >= max_attempts then now() else null end,
         started_at = null,
         updated_at = now()
   where id = p_job_id and status = 'running'
  returning status into v_status;
  return coalesce(v_status, 'missing');
end;
$$;

revoke all on function public.enqueue_local_ai_job(text, jsonb, bigint, text) from public, anon, authenticated;
revoke all on function public.claim_local_ai_job() from public, anon, authenticated;
revoke all on function public.complete_local_ai_job(uuid, jsonb) from public, anon, authenticated;
revoke all on function public.fail_local_ai_job(uuid, text) from public, anon, authenticated;
grant execute on function public.enqueue_local_ai_job(text, jsonb, bigint, text) to service_role;
grant execute on function public.claim_local_ai_job() to service_role;
grant execute on function public.complete_local_ai_job(uuid, jsonb) to service_role;
grant execute on function public.fail_local_ai_job(uuid, text) to service_role;
