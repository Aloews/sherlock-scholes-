-- Historical Transfermarkt aggregates left impossible lineup counts in the
-- season table (e.g. 134 starts from 18 appearances). The match-level feed
-- deliberately does not provide starter/substitution flags, so unknown stays
-- NULL. Keep valid verified values; clear only mathematically impossible ones.

update public.player_season_stat
   set starts = case
         when starts is not null and (starts < 0 or starts > apps) then null
         else starts
       end,
       sub_in = case
         when sub_in is not null and (sub_in < 0 or sub_in > apps) then null
         else sub_in
       end,
       sub_out = case
         when sub_out is not null and (sub_out < 0 or sub_out > apps) then null
         else sub_out
       end
 where (starts is not null and (starts < 0 or starts > apps))
    or (sub_in is not null and (sub_in < 0 or sub_in > apps))
    or (sub_out is not null and (sub_out < 0 or sub_out > apps));

do $constraints$
begin
  if not exists (
    select 1 from pg_constraint
     where conrelid = 'public.player_season_stat'::regclass
       and conname = 'player_season_stat_starts_within_apps'
  ) then
    alter table public.player_season_stat
      add constraint player_season_stat_starts_within_apps
      check (starts is null or starts between 0 and apps) not valid;
  end if;
  if not exists (
    select 1 from pg_constraint
     where conrelid = 'public.player_season_stat'::regclass
       and conname = 'player_season_stat_sub_in_within_apps'
  ) then
    alter table public.player_season_stat
      add constraint player_season_stat_sub_in_within_apps
      check (sub_in is null or sub_in between 0 and apps) not valid;
  end if;
  if not exists (
    select 1 from pg_constraint
     where conrelid = 'public.player_season_stat'::regclass
       and conname = 'player_season_stat_sub_out_within_apps'
  ) then
    alter table public.player_season_stat
      add constraint player_season_stat_sub_out_within_apps
      check (sub_out is null or sub_out between 0 and apps) not valid;
  end if;
end
$constraints$;

alter table public.player_season_stat
  validate constraint player_season_stat_starts_within_apps;
alter table public.player_season_stat
  validate constraint player_season_stat_sub_in_within_apps;
alter table public.player_season_stat
  validate constraint player_season_stat_sub_out_within_apps;

-- Preserve previously verified lineup values only when they remain plausible
-- for the new match-level appearance count. The current collector omits these
-- flags because the source match payload does not provide reliable values.
create or replace function public.apply_player_season_stats(p_tm_id text, p_rows jsonb)
returns table(written integer, linked integer)
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_written integer := 0;
  v_card uuid;
  v_existing_flags jsonb := '[]'::jsonb;
begin
  select id into v_card
    from public.cards
   where transfermarkt_id = p_tm_id
     and active
     and category in ('player', 'woman')
   limit 1;

  if v_card is null then
    return query select 0, 0;
    return;
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'season_id', season_id,
           'competition_id', competition_id,
           'club_id', club_id,
           'starts', starts,
           'sub_in', sub_in,
           'sub_out', sub_out
         )), '[]'::jsonb)
    into v_existing_flags
    from public.player_season_stat
   where tm_player_id = p_tm_id;

  delete from public.player_season_stat
   where tm_player_id = p_tm_id;

  with old_flags as (
    select *
      from jsonb_to_recordset(v_existing_flags) as f(
        season_id smallint,
        competition_id text,
        club_id text,
        starts smallint,
        sub_in smallint,
        sub_out smallint
      )
  ),
  src as (
    select distinct on (r->>'season_id', r->>'competition_id', r->>'club_id')
           (r->>'season_id')::smallint as season_id,
           r->>'competition_id' as competition_id,
           r->>'club_id' as club_id,
           v.apps,
           case
             when v.source_starts is not null then
               case when v.source_starts between 0 and v.apps then v.source_starts else null end
             when old_flags.starts between 0 and v.apps then old_flags.starts
             else null
           end as starts,
           case
             when v.source_sub_in is not null then
               case when v.source_sub_in between 0 and v.apps then v.source_sub_in else null end
             when old_flags.sub_in between 0 and v.apps then old_flags.sub_in
             else null
           end as sub_in,
           case
             when v.source_sub_out is not null then
               case when v.source_sub_out between 0 and v.apps then v.source_sub_out else null end
             when old_flags.sub_out between 0 and v.apps then old_flags.sub_out
             else null
           end as sub_out,
           coalesce((r->>'minutes')::integer, 0) as minutes,
           coalesce((r->>'goals')::smallint, 0) as goals,
           coalesce((r->>'assists')::smallint, 0) as assists,
           coalesce((r->>'own_goals')::smallint, 0) as own_goals,
           coalesce((r->>'penalty_goals')::smallint, 0) as penalty_goals,
           coalesce((r->>'yellow')::smallint, 0) as yellow,
           coalesce((r->>'yellow_red')::smallint, 0) as yellow_red,
           coalesce((r->>'red')::smallint, 0) as red,
           coalesce((r->>'team_goals')::smallint, 0) as team_goals,
           coalesce((r->>'opponent_goals')::smallint, 0) as opponent_goals
      from jsonb_array_elements(coalesce(p_rows, '[]'::jsonb)) r
      cross join lateral (
        select coalesce((r->>'apps')::smallint, 0) as apps,
               nullif(r->>'starts', '')::smallint as source_starts,
               nullif(r->>'sub_in', '')::smallint as source_sub_in,
               nullif(r->>'sub_out', '')::smallint as source_sub_out
      ) v
      left join old_flags
        on old_flags.season_id = (r->>'season_id')::smallint
       and old_flags.competition_id = r->>'competition_id'
       and old_flags.club_id = r->>'club_id'
     where coalesce(r->>'season_id', '') <> ''
       and coalesce(r->>'competition_id', '') <> ''
       and coalesce(r->>'club_id', '') <> ''
       and v.apps >= 0
     order by r->>'season_id', r->>'competition_id', r->>'club_id'
  ),
  ins as (
    insert into public.player_season_stat (
      tm_player_id, season_id, competition_id, club_id, card_id,
      apps, starts, sub_in, sub_out, minutes, goals, assists, own_goals,
      penalty_goals, yellow, yellow_red, red, team_goals, opponent_goals, fetched_at
    )
    select p_tm_id, season_id, competition_id, club_id, v_card,
           apps, starts, sub_in, sub_out, minutes, goals, assists, own_goals,
           penalty_goals, yellow, yellow_red, red, team_goals, opponent_goals, now()
      from src
    returning 1
  )
  select count(*) into v_written from ins;

  return query select v_written, 1;
end;
$function$;

revoke all on function public.apply_player_season_stats(text, jsonb) from public, anon, authenticated;
grant execute on function public.apply_player_season_stats(text, jsonb) to service_role;
comment on function public.apply_player_season_stats(text, jsonb) is
  'Replace canonical player season stats from match feed; preserve lineup flags only when within the verified appearance count, otherwise keep unknown as NULL.';

