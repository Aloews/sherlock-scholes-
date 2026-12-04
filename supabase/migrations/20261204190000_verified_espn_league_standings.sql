-- Canonical provider-backed league standings and historical player-season ranking.
-- Never derive competition tables from player appearance coverage.

alter table public.espn_league_slug
  add column if not exists display_name_ru text,
  add column if not exists display_name_en text,
  add column if not exists country_label_ru text,
  add column if not exists country_label_en text,
  add column if not exists expected_teams integer,
  add column if not exists standings_visible boolean not null default true;

update public.espn_league_slug set
  display_name_ru = case sport_key
    when 'soccer_epl' then 'Англия. Премьер-лига'
    when 'soccer_spain_la_liga' then 'Испания. Ла Лига'
    when 'soccer_italy_serie_a' then 'Италия. Серия А'
    when 'soccer_germany_bundesliga' then 'Германия. Бундеслига'
    when 'soccer_france_ligue_one' then 'Франция. Лига 1'
    when 'soccer_netherlands_eredivisie' then 'Нидерланды. Эредивизи'
    when 'soccer_portugal_primeira_liga' then 'Португалия. Примейра-лига'
    when 'soccer_turkey_super_league' then 'Турция. Суперлига'
    when 'soccer_russia_premier_league' then 'Россия. Премьер-лига'
    when 'soccer_usa_mls' then 'США. MLS'
    when 'soccer_mexico_ligamx' then 'Мексика. Лига MX'
    when 'soccer_argentina_primera_division' then 'Аргентина. Примера'
    when 'soccer_brazil_campeonato' then 'Бразилия. Серия A'
    when 'soccer_japan_j_league' then 'Япония. J1 Лига'
    when 'soccer_china_superleague' then 'Китай. Суперлига'
    when 'soccer_uefa_champs_league' then 'Лига чемпионов УЕФА'
    when 'soccer_uefa_europa_league' then 'Лига Европы УЕФА'
    when 'soccer_uefa_europa_conference_league' then 'Лига конференций УЕФА'
    when 'soccer_uefa_nations_league' then 'Лига наций УЕФА'
    when 'soccer_conmebol_copa_libertadores' then 'Кубок Либертадорес'
    when 'soccer_conmebol_copa_sudamericana' then 'Южноамериканский кубок'
    when 'soccer_uefa_champs_league_qualification' then 'Квалификация Лиги чемпионов УЕФА'
    else coalesce(display_name_ru, espn_name)
  end,
  display_name_en = espn_name,
  country_label_ru = case sport_key
    when 'soccer_epl' then 'Англия'
    when 'soccer_spain_la_liga' then 'Испания'
    when 'soccer_italy_serie_a' then 'Италия'
    when 'soccer_germany_bundesliga' then 'Германия'
    when 'soccer_france_ligue_one' then 'Франция'
    when 'soccer_netherlands_eredivisie' then 'Нидерланды'
    when 'soccer_portugal_primeira_liga' then 'Португалия'
    when 'soccer_turkey_super_league' then 'Турция'
    when 'soccer_russia_premier_league' then 'Россия'
    when 'soccer_usa_mls' then 'США'
    when 'soccer_mexico_ligamx' then 'Мексика'
    when 'soccer_argentina_primera_division' then 'Аргентина'
    when 'soccer_brazil_campeonato' then 'Бразилия'
    when 'soccer_japan_j_league' then 'Япония'
    when 'soccer_china_superleague' then 'Китай'
    when 'soccer_uefa_champs_league' then 'УЕФА'
    when 'soccer_uefa_europa_league' then 'УЕФА'
    when 'soccer_uefa_europa_conference_league' then 'УЕФА'
    when 'soccer_uefa_nations_league' then 'УЕФА'
    when 'soccer_uefa_champs_league_qualification' then 'УЕФА'
    when 'soccer_conmebol_copa_libertadores' then 'КОНМЕБОЛ'
    when 'soccer_conmebol_copa_sudamericana' then 'КОНМЕБОЛ'
    else country_label_ru
  end,
  country_label_en = case sport_key
    when 'soccer_epl' then 'England'
    when 'soccer_spain_la_liga' then 'Spain'
    when 'soccer_italy_serie_a' then 'Italy'
    when 'soccer_germany_bundesliga' then 'Germany'
    when 'soccer_france_ligue_one' then 'France'
    when 'soccer_netherlands_eredivisie' then 'Netherlands'
    when 'soccer_portugal_primeira_liga' then 'Portugal'
    when 'soccer_turkey_super_league' then 'Türkiye'
    when 'soccer_russia_premier_league' then 'Russia'
    when 'soccer_usa_mls' then 'United States'
    when 'soccer_mexico_ligamx' then 'Mexico'
    when 'soccer_argentina_primera_division' then 'Argentina'
    when 'soccer_brazil_campeonato' then 'Brazil'
    when 'soccer_japan_j_league' then 'Japan'
    when 'soccer_china_superleague' then 'China'
    when 'soccer_uefa_champs_league' then 'UEFA'
    when 'soccer_uefa_europa_league' then 'UEFA'
    when 'soccer_uefa_europa_conference_league' then 'UEFA'
    when 'soccer_uefa_nations_league' then 'UEFA'
    when 'soccer_uefa_champs_league_qualification' then 'UEFA'
    when 'soccer_conmebol_copa_libertadores' then 'CONMEBOL'
    when 'soccer_conmebol_copa_sudamericana' then 'CONMEBOL'
    else country_label_en
  end,
  expected_teams = case sport_key
    when 'soccer_epl' then 20
    when 'soccer_spain_la_liga' then 20
    when 'soccer_italy_serie_a' then 20
    when 'soccer_germany_bundesliga' then 18
    when 'soccer_france_ligue_one' then 18
    when 'soccer_netherlands_eredivisie' then 18
    when 'soccer_russia_premier_league' then 16
    else expected_teams
  end,
  standings_visible = sport_key not in (
    'soccer_uefa_champs_league',
    'soccer_uefa_europa_league',
    'soccer_uefa_europa_conference_league',
    'soccer_uefa_nations_league',
    'soccer_conmebol_copa_libertadores',
    'soccer_conmebol_copa_sudamericana',
    'soccer_uefa_champs_league_qualification'
  );

comment on column public.espn_league_slug.expected_teams is
  'Known current first-division club count. A provider snapshot with a different count is rejected rather than published.';
comment on column public.espn_league_slug.standings_visible is
  'False for cups and international tournaments that are not domestic league tables.';

create table if not exists public.espn_standings_snapshot (
  id bigserial primary key,
  sport_key text not null references public.espn_league_slug(sport_key) on delete cascade,
  season_year integer not null check (season_year between 1888 and 2200),
  season_display_name text not null,
  total_teams integer not null check (total_teams >= 4),
  group_count integer not null check (group_count >= 1),
  fingerprint text not null,
  fetched_at timestamptz not null default now()
);

create index if not exists espn_standings_snapshot_latest_idx
  on public.espn_standings_snapshot(sport_key, fetched_at desc);

create table if not exists public.espn_standings_entry (
  snapshot_id bigint not null references public.espn_standings_snapshot(id) on delete cascade,
  group_key text not null,
  group_name text not null,
  team_id text not null,
  team_name text not null,
  crest_url text,
  place integer not null check (place >= 1),
  played integer not null check (played >= 0),
  wins integer not null check (wins >= 0),
  draws integer not null check (draws >= 0),
  losses integer not null check (losses >= 0),
  goals_for integer not null check (goals_for >= 0),
  goals_against integer not null check (goals_against >= 0),
  goal_diff integer not null,
  points integer not null check (points >= 0),
  form text,
  primary key (snapshot_id, group_key, team_id),
  unique (snapshot_id, group_key, place),
  unique (snapshot_id, team_id),
  check (played = wins + draws + losses),
  check (goal_diff = goals_for - goals_against),
  check (form is null or form ~ '^[WDLw dl-]{0,20}$')
);

create index if not exists espn_standings_entry_order_idx
  on public.espn_standings_entry(snapshot_id, group_key, place);

alter table public.espn_standings_snapshot enable row level security;
alter table public.espn_standings_entry enable row level security;
revoke all on public.espn_standings_snapshot from public, anon, authenticated;
revoke all on public.espn_standings_entry from public, anon, authenticated;
grant select, insert, update, delete on public.espn_standings_snapshot to service_role;
grant select, insert, update, delete on public.espn_standings_entry to service_role;
grant usage, select on sequence public.espn_standings_snapshot_id_seq to service_role;

-- The RPC stages and validates the whole response before publishing it.
-- PostgreSQL transaction semantics ensure that malformed or partial snapshots
-- never replace the last known-good snapshot.
create or replace function public.apply_verified_espn_standings(
  p_sport_key text,
  p_snapshot jsonb
)
returns table(snapshot_id bigint, total_teams integer, group_count integer)
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_expected integer;
  v_season_year integer;
  v_season_name text;
  v_groups jsonb;
  v_group jsonb;
  v_entry jsonb;
  v_group_key text;
  v_group_name text;
  v_snapshot_id bigint;
  v_total integer := 0;
  v_group_count integer := 0;
  v_idx integer := 0;
  v_played integer;
  v_wins integer;
  v_draws integer;
  v_losses integer;
  v_gf integer;
  v_ga integer;
  v_gd integer;
  v_points integer;
  v_place integer;
begin
  if jsonb_typeof(p_snapshot) <> 'object' then
    raise exception 'standings_payload_must_be_object';
  end if;
  select expected_teams into v_expected
    from public.espn_league_slug
   where sport_key = p_sport_key
   for update;
  if not found then raise exception 'unknown_espn_league'; end if;

  begin
    v_season_year := (p_snapshot->>'season_year')::integer;
  exception when others then
    raise exception 'invalid_standings_season';
  end;
  if v_season_year < extract(year from now())::integer - 1
     or v_season_year > extract(year from now())::integer + 1 then
    raise exception 'unexpected_standings_season:%', v_season_year;
  end if;
  v_season_name := nullif(btrim(p_snapshot->>'season_display_name'), '');
  if v_season_name is null then raise exception 'missing_standings_season_name'; end if;
  v_groups := p_snapshot->'groups';
  if jsonb_typeof(v_groups) <> 'array' or jsonb_array_length(v_groups) = 0 then
    raise exception 'standings_groups_missing';
  end if;

  create temporary table if not exists _espn_standings_stage (
    group_key text not null,
    group_name text not null,
    team_id text not null,
    team_name text not null,
    crest_url text,
    place integer not null,
    played integer not null,
    wins integer not null,
    draws integer not null,
    losses integer not null,
    goals_for integer not null,
    goals_against integer not null,
    goal_diff integer not null,
    points integer not null,
    form text,
    primary key(group_key, team_id),
    unique(group_key, place),
    unique(team_id)
  ) on commit drop;
  truncate table _espn_standings_stage;

  for v_group in select value from jsonb_array_elements(v_groups)
  loop
    v_idx := v_idx + 1;
    v_group_key := coalesce(nullif(btrim(v_group->>'group_key'), ''), 'group-' || v_idx::text);
    v_group_name := coalesce(nullif(btrim(v_group->>'group_name'), ''), 'Overall');
    if jsonb_typeof(v_group->'entries') <> 'array' then
      raise exception 'standings_group_entries_missing:%', v_group_key;
    end if;
    if jsonb_array_length(v_group->'entries') < 4 then
      raise exception 'standings_group_too_small:%', v_group_key;
    end if;
    v_group_count := v_group_count + 1;

    for v_entry in select value from jsonb_array_elements(v_group->'entries')
    loop
      if coalesce(btrim(v_entry->>'team_id'), '') !~ '^[0-9]+$'
         or coalesce(btrim(v_entry->>'team_name'), '') = '' then
        raise exception 'invalid_standings_team_identity:%', v_group_key;
      end if;
      begin
        v_place := (v_entry->>'place')::integer;
        v_played := (v_entry->>'played')::integer;
        v_wins := (v_entry->>'wins')::integer;
        v_draws := (v_entry->>'draws')::integer;
        v_losses := (v_entry->>'losses')::integer;
        v_gf := (v_entry->>'goals_for')::integer;
        v_ga := (v_entry->>'goals_against')::integer;
        v_gd := (v_entry->>'goal_diff')::integer;
        v_points := (v_entry->>'points')::integer;
      exception when others then
        raise exception 'invalid_standings_numeric_stat:%', v_group_key;
      end;
      if v_place < 1 or v_played < 0 or v_wins < 0 or v_draws < 0 or v_losses < 0
         or v_gf < 0 or v_ga < 0 or v_points < 0 then
        raise exception 'negative_or_invalid_standings_stat:%', v_group_key;
      end if;
      if v_played <> v_wins + v_draws + v_losses then
        raise exception 'played_does_not_equal_wdl:%:%', v_group_key, v_entry->>'team_name';
      end if;
      if v_gd <> v_gf - v_ga then
        raise exception 'goal_difference_mismatch:%:%', v_group_key, v_entry->>'team_name';
      end if;
      if nullif(v_entry->>'form', '') is not null
         and (v_entry->>'form') !~* '^[WDL -]{1,20}$' then
        raise exception 'invalid_standings_form:%', v_group_key;
      end if;

      insert into _espn_standings_stage values (
        v_group_key, v_group_name, btrim(v_entry->>'team_id'),
        btrim(v_entry->>'team_name'), nullif(v_entry->>'crest_url',''),
        v_place, v_played, v_wins, v_draws, v_losses, v_gf, v_ga, v_gd,
        v_points, nullif(upper(v_entry->>'form'),'')
      );
      v_total := v_total + 1;
    end loop;
  end loop;

  if v_total < 6 then raise exception 'standings_snapshot_too_small'; end if;
  if v_expected is not null and v_total <> v_expected then
    raise exception 'standings_team_count_mismatch:expected_%,received_%', v_expected, v_total;
  end if;

  insert into public.espn_standings_snapshot(
    sport_key, season_year, season_display_name, total_teams, group_count, fingerprint
  ) values (
    p_sport_key, v_season_year, v_season_name, v_total, v_group_count,
    md5(p_snapshot::text)
  ) returning id into v_snapshot_id;

  insert into public.espn_standings_entry(
    snapshot_id, group_key, group_name, team_id, team_name, crest_url, place,
    played, wins, draws, losses, goals_for, goals_against, goal_diff, points, form
  )
  select v_snapshot_id, group_key, group_name, team_id, team_name, crest_url, place,
         played, wins, draws, losses, goals_for, goals_against, goal_diff, points, form
    from _espn_standings_stage;

  delete from public.espn_standings_snapshot
   where sport_key = p_sport_key
     and fetched_at < now() - interval '180 days';

  return query select v_snapshot_id, v_total, v_group_count;
end;
$function$;

revoke all on function public.apply_verified_espn_standings(text, jsonb) from public, anon, authenticated;
grant execute on function public.apply_verified_espn_standings(text, jsonb) to service_role;

-- Only fresh provider snapshots appear in the public league selector. The
-- old player-stat-derived club_match data is deliberately not consulted.
create or replace function public.league_list(p_lang text default 'ru', p_limit integer default 30)
returns table (tournament text, country text, teams integer, matches integer, season_start date)
language sql stable
security definer
set search_path = public
as $function$
  select case when left(coalesce(p_lang, 'ru'), 2) = 'ru'
              then l.display_name_ru else l.display_name_en end,
         case when left(coalesce(p_lang, 'ru'), 2) = 'ru' then l.country_label_ru else l.country_label_en end,
         s.total_teams,
         coalesce((select floor(sum(e.played)::numeric / 2)::integer
                     from public.espn_standings_entry e
                    where e.snapshot_id = s.id), 0),
         s.fetched_at::date
    from public.espn_league_slug l
    join lateral (
      select snap.*
        from public.espn_standings_snapshot snap
       where snap.sport_key = l.sport_key
         and snap.fetched_at >= now() - interval '48 hours'
       order by snap.fetched_at desc, snap.id desc
       limit 1
    ) s on true
   where l.standings_visible
   order by l.display_name_en
   limit greatest(1, least(coalesce(p_limit, 30), 100))
$function$;

drop function if exists public.verified_league_table(text, text);
create function public.verified_league_table(p_tournament text, p_lang text default 'ru')
returns table (
  place integer,
  club_key text,
  name text,
  crest_url text,
  played integer,
  wins integer,
  draws integer,
  losses integer,
  goals_for integer,
  goals_against integer,
  goal_diff integer,
  points integer,
  form text,
  group_name text
)
language sql stable
security definer
set search_path = public
as $function$
  with selected_league as (
    select l.sport_key, l.espn_name, l.country_label_ru
      from public.espn_league_slug l
     where p_tournament in (l.display_name_ru, l.display_name_en, l.espn_name, l.espn_slug)
     limit 1
  ),
  latest as (
    select s.id, s.sport_key
      from public.espn_standings_snapshot s
      join selected_league l on l.sport_key = s.sport_key
     where s.fetched_at >= now() - interval '48 hours'
     order by s.fetched_at desc, s.id desc
     limit 1
  )
  select e.place,
         coalesce(local.club_key, 'espn:' || e.team_id),
         e.team_name,
         e.crest_url,
         e.played, e.wins, e.draws, e.losses, e.goals_for, e.goals_against,
         e.goal_diff, e.points, lower(e.form),
         case when (select count(*) from public.espn_standings_entry x
                     where x.snapshot_id = e.snapshot_id) =
                   (select count(*) from public.espn_standings_entry x
                     where x.snapshot_id = e.snapshot_id and x.group_key = e.group_key)
              then null else e.group_name end
    from latest s
    join public.espn_standings_entry e on e.snapshot_id = s.id
    left join lateral (
      select min(f.club_key) as club_key
        from public.football_club f
        join selected_league league on league.sport_key = s.sport_key
       where f.kind = 'club'
         and f.country = league.country_label_ru
         and (
           lower(btrim(coalesce(f.name_en, ''))) = lower(btrim(e.team_name))
           or lower(btrim(f.name)) = lower(btrim(e.team_name))
           or exists (
             select 1
               from public.club_name_seen alias
              where alias.club_key = f.club_key
                and lower(btrim(alias.team)) = lower(btrim(e.team_name))
                and coalesce(alias.national_only, false) = false
                and (coalesce(alias.scope, '') = ''
                     or alias.scope = league.country_label_ru)
           )
         )
      having count(distinct f.club_key) = 1
    ) local on true
   order by e.group_key, e.place, e.team_name
$function$;

revoke all on function public.verified_league_table(text, text) from public;
grant execute on function public.verified_league_table(text, text) to anon, authenticated, service_role;

-- Compatibility endpoint for older clients. Single-table leagues remain
-- available; multi-group competitions deliberately return no flattened table.
create or replace function public.league_table(p_tournament text, p_lang text default 'ru')
returns table (
  place integer,
  club_key text,
  name text,
  crest_url text,
  played integer,
  wins integer,
  draws integer,
  losses integer,
  goals_for integer,
  goals_against integer,
  goal_diff integer,
  points integer,
  form text
)
language sql stable
security definer
set search_path = public
as $function$
  select t.place, t.club_key, t.name, t.crest_url, t.played, t.wins,
         t.draws, t.losses, t.goals_for, t.goals_against, t.goal_diff,
         t.points, t.form
    from public.verified_league_table(p_tournament, p_lang) t
   where t.group_name is null
   order by t.place
$function$;

revoke all on function public.league_table(text, text) from public;
grant execute on function public.league_table(text, text) to anon, authenticated, service_role;
comment on function public.league_table(text, text) is
  'Compatibility API over validated ESPN standings; does not flatten multi-group competitions.';
revoke all on function public.league_list(text, integer) from public;
grant execute on function public.league_list(text, integer) to anon, authenticated, service_role;

-- Season performance: year/decade/range queries are ranked by source-backed
-- season totals, not by current fame, current position, or a language model.
create or replace function public.rank_player_season_performance(
  p_from_season integer,
  p_to_season integer,
  p_countries text[] default null,
  p_position text default null,
  p_competition_id text default null,
  p_women boolean default false,
  p_limit integer default 50
)
returns table (
  card_id uuid,
  name text,
  name_en text,
  photo_url text,
  country text,
  position_ru text,
  goals integer,
  assists integer,
  apps integer,
  minutes integer
)
language sql stable
security definer
set search_path = public
as $function$
  select c.id,
         c.name,
         c.name_en,
         c.photo_url,
         c.country,
         c.position_ru,
         sum(ps.goals)::integer,
         sum(ps.assists)::integer,
         sum(ps.apps)::integer,
         sum(ps.minutes)::integer
    from public.player_season_stat ps
    join public.cards c on c.id = ps.card_id
    left join public.tm_club source_club on source_club.id = ps.club_id
    left join public.tm_competition source_competition on source_competition.id = ps.competition_id
   where p_from_season between 1888 and extract(year from now())::integer + 1
     and p_to_season between p_from_season and p_from_season + 19
     and ps.season_id between p_from_season and p_to_season
     and ps.apps > 0
     -- Do not count senior/youth national-team appearances as club performance.
     -- Transfermarkt exposes this directly on tm_club; do not infer it from labels.
     and not coalesce(source_club.is_national_team, false)
     -- Competition type 7 is youth football; retain senior league/cup records.
     and coalesce(source_competition.type_id, 0) <> 7
     and c.active
     and c.category = 'player'
     and (p_countries is null or c.country = any(p_countries))
     and (p_competition_id is null or ps.competition_id = p_competition_id)
     and (not p_women or c.tags @> array['women']::text[] or c.tags @> array['female']::text[])
     and case coalesce(p_position, '')
       when '' then true
       when 'forward' then c.tags @> array['forward']::text[]
         or lower(coalesce(c.position_ru, '')) ~ 'напада|форвард|forward|striker|winger'
       when 'defender' then c.tags @> array['defender']::text[]
         or lower(coalesce(c.position_ru, '')) ~ 'защит|defend|back'
       when 'midfielder' then c.tags @> array['midfielder']::text[]
         or lower(coalesce(c.position_ru, '')) ~ 'полузащит|опорник|midfield'
       when 'goalkeeper' then c.tags @> array['goalkeeper']::text[]
         or lower(coalesce(c.position_ru, '')) ~ 'вратар|голкипер|goalkeeper|keeper'
       else false
     end
   group by c.id, c.name, c.name_en, c.photo_url, c.country, c.position_ru, c.fame
  having sum(ps.apps) > 0
   order by sum(ps.goals) desc, sum(ps.assists) desc, sum(ps.minutes) desc,
            sum(ps.apps) desc, c.fame desc nulls last, c.name
   limit greatest(1, least(coalesce(p_limit, 50), 100))
$function$;

revoke all on function public.rank_player_season_performance(integer, integer, text[], text, text, boolean, integer)
  from public, anon, authenticated;
grant execute on function public.rank_player_season_performance(integer, integer, text[], text, text, boolean, integer)
  to service_role;

comment on function public.rank_player_season_performance(integer, integer, text[], text, text, boolean, integer) is
  'Ranks active canonical player cards by aggregated Transfermarkt season goals, assists, minutes and appearances; supports country and position constraints without LLM re-ranking.';

