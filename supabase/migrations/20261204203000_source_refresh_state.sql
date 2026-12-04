-- Track verified source checks separately from returned transfer/roster rows.
-- A successful "no transfers" response is real data and must not be re-queued
-- every night. Provider blocks and parser failures must remain retryable.

create table if not exists public.player_transfer_refresh_state (
  tm_player_id text primary key,
  last_attempt_at timestamptz not null default now(),
  last_checked_at timestamptz,
  status text not null check (status in ('success','no_transfers','not_found','failed','blocked')),
  transfer_count integer check (transfer_count is null or transfer_count >= 0),
  http_status integer,
  consecutive_failures integer not null default 0 check (consecutive_failures >= 0),
  last_error text
);

comment on table public.player_transfer_refresh_state is
  'Verified refresh state for Transfermarkt transfer history. Separates a successful empty history from an upstream failure.';

create index if not exists player_transfer_refresh_due_idx
  on public.player_transfer_refresh_state(last_checked_at nulls first, last_attempt_at nulls first);

-- Existing rows prove that a transfer-history request already succeeded.
insert into public.player_transfer_refresh_state(
  tm_player_id,last_attempt_at,last_checked_at,status,transfer_count,consecutive_failures
)
select t.tm_player_id,max(t.fetched_at),max(t.fetched_at),'success',count(*)::integer,0
  from public.player_transfer t
 group by t.tm_player_id
on conflict(tm_player_id) do update
  set last_checked_at = greatest(
        coalesce(player_transfer_refresh_state.last_checked_at,'epoch'::timestamptz),
        excluded.last_checked_at
      ),
      last_attempt_at = greatest(
        player_transfer_refresh_state.last_attempt_at,
        excluded.last_attempt_at
      ),
      status = case
        when player_transfer_refresh_state.status in ('failed','blocked')
          then player_transfer_refresh_state.status
        else 'success'
      end,
      transfer_count = excluded.transfer_count,
      consecutive_failures = case
        when player_transfer_refresh_state.status in ('failed','blocked')
          then player_transfer_refresh_state.consecutive_failures
        else 0
      end;

alter table public.player_transfer_refresh_state enable row level security;
revoke all on public.player_transfer_refresh_state from public, anon, authenticated;
grant select,insert,update,delete on public.player_transfer_refresh_state to service_role;

create or replace function public.record_player_transfer_refresh(
  p_tm_id text,
  p_status text,
  p_transfer_count integer default null,
  p_http_status integer default null,
  p_error text default null
)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_checked boolean;
begin
  if nullif(btrim(p_tm_id),'') is null then
    raise exception 'transfer refresh requires a player id';
  end if;
  if p_status not in ('success','no_transfers','not_found','failed','blocked') then
    raise exception 'invalid transfer refresh status: %',p_status;
  end if;
  if p_transfer_count is not null and p_transfer_count < 0 then
    raise exception 'transfer count cannot be negative';
  end if;
  v_checked := p_status in ('success','no_transfers','not_found');

  insert into public.player_transfer_refresh_state(
    tm_player_id,last_attempt_at,last_checked_at,status,transfer_count,
    http_status,consecutive_failures,last_error
  ) values (
    p_tm_id,now(),case when v_checked then now() else null end,p_status,
    p_transfer_count,p_http_status,case when v_checked then 0 else 1 end,
    case when v_checked then null else left(coalesce(p_error,''),500) end
  )
  on conflict(tm_player_id) do update set
    last_attempt_at = now(),
    last_checked_at = case when v_checked then now()
                           else player_transfer_refresh_state.last_checked_at end,
    status = p_status,
    transfer_count = case when v_checked then p_transfer_count
                          else player_transfer_refresh_state.transfer_count end,
    http_status = p_http_status,
    consecutive_failures = case when v_checked then 0
                                else player_transfer_refresh_state.consecutive_failures + 1 end,
    last_error = case when v_checked then null else left(coalesce(p_error,''),500) end;
  return true;
end;
$function$;

revoke all on function public.record_player_transfer_refresh(text,text,integer,integer,text)
  from public, anon, authenticated;
grant execute on function public.record_player_transfer_refresh(text,text,integer,integer,text)
  to service_role;

create or replace function public.transfers_to_refresh(
  p_min_value bigint default 600000,
  p_stale_days integer default 0,
  p_limit integer default 150
)
returns table(
  card_id uuid,name_en text,transfermarkt_id text,
  market_value_eur bigint,last_fetched timestamptz
)
language sql
stable
security definer
set search_path = public
set statement_timeout = '60s'
as $function$
  with legacy_seen as (
    select t.tm_player_id,max(t.fetched_at) as seen
      from public.player_transfer t
     group by t.tm_player_id
  ),
  candidates as (
    select c.id,c.name_en,c.transfermarkt_id,c.market_value_eur,
           coalesce(s.last_checked_at,l.seen) as last_fetched,
           s.last_attempt_at,s.status,s.consecutive_failures
      from public.cards c
      left join public.player_transfer_refresh_state s
        on s.tm_player_id = c.transfermarkt_id
      left join legacy_seen l on l.tm_player_id = c.transfermarkt_id
     where c.active
       and c.category = 'player'
       and c.transfermarkt_id is not null
       and c.market_value_eur >= p_min_value
       and (
         (coalesce(p_stale_days,0) <= 0
           and l.seen is null
           and s.last_checked_at is null)
         or
         (p_stale_days > 0
           and coalesce(s.last_checked_at,l.seen) is not null
           and coalesce(s.last_checked_at,l.seen) <
               now() - make_interval(days => p_stale_days))
       )
       -- Exponential backoff for source/network failures, capped at 72h.
       -- Failed rows cannot monopolize every daily batch.
       and (
         s.last_attempt_at is null
         or s.status not in ('failed','blocked')
         or s.last_attempt_at <
            now() - make_interval(hours => least(72,greatest(6,coalesce(s.consecutive_failures,1)*6)))
       )
  )
  select c.id,c.name_en,c.transfermarkt_id,c.market_value_eur,c.last_fetched
    from candidates c
   order by c.last_fetched nulls first,c.last_attempt_at nulls first,
            c.market_value_eur desc nulls last,c.transfermarkt_id
   limit greatest(1,least(coalesce(p_limit,150),5000))
$function$;

revoke all on function public.transfers_to_refresh(bigint,integer,integer) from public,anon,authenticated;
grant execute on function public.transfers_to_refresh(bigint,integer,integer) to service_role;

create table if not exists public.club_roster_refresh_state (
  club_key text primary key,
  last_attempt_at timestamptz not null default now(),
  last_success_at timestamptz,
  status text not null check (status in ('success','no_bridge','provider_blocked','parse_empty','write_failed')),
  roster_count integer check (roster_count is null or roster_count >= 0),
  http_status integer,
  response_bytes integer,
  consecutive_failures integer not null default 0 check (consecutive_failures >= 0),
  last_error text
);

comment on table public.club_roster_refresh_state is
  'Per-club Transfermarkt roster collection state; records provider blocks and parser failures without treating them as empty squads.';

create index if not exists club_roster_refresh_due_idx
  on public.club_roster_refresh_state(last_success_at nulls first,last_attempt_at nulls first);

insert into public.club_roster_refresh_state(
  club_key,last_attempt_at,last_success_at,status,roster_count,consecutive_failures
)
select r.club_key,max(r.fetched_at),max(r.fetched_at),'success',count(*)::integer,0
  from public.club_roster r
 group by r.club_key
on conflict(club_key) do update
  set last_success_at = greatest(
        coalesce(club_roster_refresh_state.last_success_at,'epoch'::timestamptz),
        excluded.last_success_at
      ),
      last_attempt_at = greatest(
        club_roster_refresh_state.last_attempt_at,
        excluded.last_attempt_at
      ),
      status = case
        when club_roster_refresh_state.status in ('provider_blocked','parse_empty','write_failed')
          then club_roster_refresh_state.status
        else 'success'
      end,
      roster_count = excluded.roster_count,
      consecutive_failures = case
        when club_roster_refresh_state.status in ('provider_blocked','parse_empty','write_failed')
          then club_roster_refresh_state.consecutive_failures
        else 0
      end;

alter table public.club_roster_refresh_state enable row level security;
revoke all on public.club_roster_refresh_state from public,anon,authenticated;
grant select,insert,update,delete on public.club_roster_refresh_state to service_role;

create or replace function public.record_club_roster_refresh(
  p_club_key text,
  p_status text,
  p_roster_count integer default null,
  p_http_status integer default null,
  p_response_bytes integer default null,
  p_error text default null
)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_success boolean;
begin
  if nullif(btrim(p_club_key),'') is null then
    raise exception 'roster refresh requires club key';
  end if;
  if p_status not in ('success','no_bridge','provider_blocked','parse_empty','write_failed') then
    raise exception 'invalid roster refresh status: %',p_status;
  end if;
  v_success := p_status = 'success';
  insert into public.club_roster_refresh_state(
    club_key,last_attempt_at,last_success_at,status,roster_count,http_status,
    response_bytes,consecutive_failures,last_error
  ) values (
    p_club_key,now(),case when v_success then now() else null end,p_status,
    p_roster_count,p_http_status,p_response_bytes,case when v_success then 0 else 1 end,
    case when v_success then null else left(coalesce(p_error,''),500) end
  )
  on conflict(club_key) do update set
    last_attempt_at = now(),
    last_success_at = case when v_success then now()
                           else club_roster_refresh_state.last_success_at end,
    status = p_status,
    roster_count = case when v_success then p_roster_count
                        else club_roster_refresh_state.roster_count end,
    http_status = p_http_status,
    response_bytes = p_response_bytes,
    consecutive_failures = case when v_success then 0
                                else club_roster_refresh_state.consecutive_failures + 1 end,
    last_error = case when v_success then null else left(coalesce(p_error,''),500) end;
  return true;
end;
$function$;

revoke all on function public.record_club_roster_refresh(text,text,integer,integer,integer,text)
  from public,anon,authenticated;
grant execute on function public.record_club_roster_refresh(text,text,integer,integer,integer,text)
  to service_role;

create or replace function public.club_rosters_to_refresh(p_limit integer default 200)
returns table(
  club_key text,name text,name_en text,transfermarkt_id text,
  crest_url text,last_success_at timestamptz,last_status text
)
language sql
stable
security definer
set search_path = public
as $function$
  select f.club_key,f.name,f.name_en,f.transfermarkt_id,f.crest_url,
         s.last_success_at,s.status
    from public.football_club f
    left join public.club_roster_refresh_state s on s.club_key=f.club_key
   where f.kind='club'
     and (
       (
         f.transfermarkt_id is not null
         and (
           s.club_key is null
           or (s.status = 'no_bridge' and s.last_attempt_at < now()-interval '30 days')
           or (s.status='success' and s.last_success_at is not null
               and s.last_success_at < now()-interval '7 days')
           or (
             s.status in ('provider_blocked','parse_empty','write_failed')
             and s.last_attempt_at <
               now()-make_interval(hours => least(72,greatest(6,coalesce(s.consecutive_failures,1)*6)))
           )
         )
       )
       or (
         f.transfermarkt_id is null
         and (
           s.club_key is null
           or (s.status='no_bridge' and s.last_attempt_at < now()-interval '30 days')
           or (s.status in ('provider_blocked','parse_empty','write_failed')
               and s.last_attempt_at <
                 now()-make_interval(hours => least(72,greatest(6,coalesce(s.consecutive_failures,1)*6))))
         )
       )
     )
   order by (f.transfermarkt_id is null),s.last_success_at nulls first,
            s.last_attempt_at nulls first,f.club_key
   limit greatest(1,least(coalesce(p_limit,200),1000))
$function$;

revoke all on function public.club_rosters_to_refresh(integer) from public,anon,authenticated;
grant execute on function public.club_rosters_to_refresh(integer) to service_role;

NOTIFY pgrst,'reload schema';
