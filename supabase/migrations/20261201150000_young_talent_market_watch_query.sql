-- Date-scoped market-watch query.
--
-- The view computes window functions across every historical snapshot before
-- PostgREST can apply its snapshot_date filter. On production this made a
-- request for 6,252 current-day rows scan/window ~207k historical rows and hit
-- the PostgREST statement timeout. This RPC restricts the working set to the
-- requested day first, then uses the existing (card_id, snapshot_date DESC)
-- index for one previous-price lookup per current card.
create or replace function public.young_talent_market_watch_for_date(
  p_snapshot_date date,
  p_limit integer default 20
)
returns table (
  snapshot_date date,
  card_id uuid,
  player_name text,
  age smallint,
  market_value_eur bigint,
  market_value_at date,
  verified_honours_count smallint,
  verified_award_wins integer,
  previous_market_value_eur bigint,
  previous_snapshot_date date,
  price_change_pct numeric,
  base_score numeric(6,3),
  score numeric(6,3),
  confidence text,
  score_components jsonb,
  source_url text,
  model_version text,
  source_fetched_at timestamptz,
  season_apps smallint,
  season_goals smallint,
  season_assists smallint,
  season_minutes integer,
  season_stats_fetched_at timestamptz
)
language sql
stable
security invoker
set search_path = public, pg_temp
as $function$
  with current_rows as materialized (
    select s.*
      from public.young_talent_market_snapshot s
     where s.snapshot_date = p_snapshot_date
  ),
  scored as (
    select
      c.*,
      prior.market_value_eur as previous_market_value_eur,
      prior.snapshot_date as previous_snapshot_date,
      totals.snapshots_seen,
      case
        when prior.market_value_eur is null or prior.market_value_eur <= 0
          then null::numeric
        else round(
          100.0 * (c.market_value_eur - prior.market_value_eur)::numeric
          / prior.market_value_eur::numeric,
          2
        )
      end as price_change_pct
    from current_rows c
    left join lateral (
      select p.market_value_eur, p.snapshot_date
        from public.young_talent_market_snapshot p
       where p.card_id = c.card_id
         and p.snapshot_date < c.snapshot_date
       order by p.snapshot_date desc
       limit 1
    ) prior on true
    left join lateral (
      select count(*)::integer as snapshots_seen
        from public.young_talent_market_snapshot h
       where h.card_id = c.card_id
         and h.snapshot_date <= c.snapshot_date
    ) totals on true
  )
  select
    s.snapshot_date,
    s.card_id,
    s.player_name,
    s.age,
    s.market_value_eur,
    s.market_value_at,
    s.verified_honours_count,
    s.verified_award_wins,
    s.previous_market_value_eur,
    s.previous_snapshot_date,
    s.price_change_pct,
    s.base_score,
    greatest(
      0::numeric,
      least(
        100::numeric,
        s.base_score + greatest(
          -10::numeric,
          least(20::numeric, coalesce(s.price_change_pct, 0) * 0.5)
        )
      )
    )::numeric(6,3) as score,
    case
      when s.snapshots_seen >= 3
       and s.market_value_at >= s.snapshot_date - 45
       and s.verified_honours_count > 0
       and s.season_stats_fetched_at >= (s.snapshot_date - 14)::timestamptz
        then 'high'
      when s.snapshots_seen >= 2
       and s.market_value_at >= s.snapshot_date - 90
        then 'medium'
      else 'low'
    end as confidence,
    s.score_components || jsonb_build_object(
      'market_value_age_days', s.snapshot_date - s.market_value_at,
      'price_change_pct', s.price_change_pct,
      'momentum_score', greatest(
        -10::numeric,
        least(20::numeric, coalesce(s.price_change_pct, 0) * 0.5)
      ),
      'previous_market_value_eur', s.previous_market_value_eur,
      'snapshots_seen', s.snapshots_seen
    ) as score_components,
    s.source_url,
    s.model_version,
    s.source_fetched_at,
    s.season_apps,
    s.season_goals,
    s.season_assists,
    s.season_minutes,
    s.season_stats_fetched_at
  from scored s
  order by score desc, s.verified_award_wins desc, s.market_value_eur desc
  limit greatest(1, least(coalesce(p_limit, 20), 100));
$function$;

revoke all on function public.young_talent_market_watch_for_date(date, integer)
  from public, anon, authenticated;
grant execute on function public.young_talent_market_watch_for_date(date, integer)
  to service_role;

comment on function public.young_talent_market_watch_for_date(date, integer)
  is 'Efficient date-scoped youth-market ranking; computes historical movement only for players in the requested daily snapshot.';
