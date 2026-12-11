-- The migration must convert recent unsupported zero flags to NULL.
do $$
begin
  if not exists (
    select 1 from public.player_season_stat
     where tm_player_id = '102' and season_id = 2026 and competition_id = 'GB1'
       and starts is null and sub_in is null and sub_out is null
  ) then
    raise exception 'recent unsupported lineup flags must be NULL, not zero';
  end if;
end $$;

-- Impossible historical aggregate counts are cleared to unknown, not clamped.
do $test$
begin
  if not exists (
    select 1 from public.player_season_stat
     where tm_player_id='103' and season_id=2024 and competition_id='GB1'
       and starts is null and sub_in is null and sub_out is null
  ) then
    raise exception 'impossible historical lineup counts were not cleared to NULL';
  end if;
end
$test$;

-- A new refresh with impossible source flags must not reintroduce them.
select * from public.apply_player_season_stats(
  '103',
  '[{"season_id":2024,"competition_id":"GB1","club_id":"11","apps":2,"starts":18,"sub_in":4,"sub_out":-1,"minutes":180,"goals":1,"assists":0}]'::jsonb
);

do $test$
begin
  if not exists (
    select 1 from public.player_season_stat
     where tm_player_id='103' and season_id=2024 and competition_id='GB1'
       and apps=2 and starts is null and sub_in is null and sub_out is null
  ) then
    raise exception 'impossible source lineup flags were stored instead of NULL';
  end if;
end
$test$;

-- Refresh a player without lineup flags. Verified prior values for the same
-- season/competition/club must survive the full-history replacement.
select * from public.apply_player_season_stats(
  '101',
  '[{"season_id":2026,"competition_id":"UNLA","club_id":"3440","apps":4,"minutes":360,"goals":0,"assists":4}]'::jsonb
);

do $$
begin
  if not exists (
    select 1 from public.player_season_stat
     where tm_player_id = '101' and season_id = 2026 and competition_id = 'UNLA'
       and starts = 3 and sub_in = 1 and sub_out = 1
  ) then
    raise exception 'verified prior lineup flags were not preserved';
  end if;
end $$;

-- A new row without source lineup data must remain unknown, not become zero.
select * from public.apply_player_season_stats(
  '102',
  '[{"season_id":2026,"competition_id":"GB1","club_id":"11","apps":8,"minutes":652,"goals":2,"assists":0}]'::jsonb
);

do $$
begin
  if not exists (
    select 1 from public.player_season_stat
     where tm_player_id = '102' and season_id = 2026 and competition_id = 'GB1'
       and starts is null and sub_in is null and sub_out is null
  ) then
    raise exception 'unknown lineup flags for new rows must stay NULL';
  end if;
end $$;
