-- Split the club data rebuild into independently bounded pg_cron jobs.
-- The old single rebuild_clubs_all() call exceeded the 2-minute scheduled
-- statement timeout after running directory, squad, match, prune and crest
-- work in one transaction. Each result now commits independently.

create index if not exists player_match_stats_club_refresh_order_idx
  on public.player_match_stats (
    match_date,
    tournament,
    home_team,
    away_team,
    fetched_at desc nulls last,
    home_score desc nulls last,
    away_score desc nulls last
  )
  where not disputed
    and home_score is not null
    and away_score is not null;

comment on index public.player_match_stats_club_refresh_order_idx is
  'Covers the full DISTINCT ON order for rebuild_club_matches, avoiding an incremental sort over the whole 365-day window.';

-- The match materialization is now isolated from the other rebuild steps.
-- Give it enough time for a cold cache while keeping a hard upper bound.
alter function public.rebuild_club_matches() set statement_timeout = '90s';
alter function public.rebuild_club_matches() set work_mem = '128MB';

do $schedule$
declare
  v_job_id bigint;
  v_database text;
  v_username text;
  step record;
begin
  -- Retain the existing job identity and role, but make it rebuild only the
  -- directory/aliases. The remaining operations are scheduled below.
  select jobid,database,username
    into v_job_id,v_database,v_username
    from cron.job
   where jobname = 'rebuild-football-clubs'
   order by jobid
   limit 1;

  if v_job_id is null then
    perform cron.schedule(
      'rebuild-football-clubs',
      '25 6 * * *',
      'select public.rebuild_football_clubs()'
    );
  else
    perform cron.alter_job(
      v_job_id,
      '25 6 * * *',
      'select public.rebuild_football_clubs()',
      v_database,
      v_username,
      true
    );
  end if;

  for step in
    select * from (values
      ('merge-seeded-clubs','27 6 * * *','select public.merge_seeded_clubs()'),
      ('rebuild-club-squads','29 6 * * *','select public.rebuild_club_squads()'),
      ('rebuild-club-matches','32 6 * * *','select public.rebuild_club_matches()'),
      ('prune-orphan-clubs','34 6 * * *','select public.prune_orphan_clubs()'),
      ('apply-club-crests','37 6 * * *','select public.apply_club_crests()')
    ) as scheduled(job_name,job_schedule,job_command)
  loop
    select jobid,database,username
      into v_job_id,v_database,v_username
      from cron.job
     where jobname = step.job_name
     order by jobid
     limit 1;

    if v_job_id is null then
      perform cron.schedule(step.job_name,step.job_schedule,step.job_command);
    else
      perform cron.alter_job(
        v_job_id,
        step.job_schedule,
        step.job_command,
        v_database,
        v_username,
        true
      );
    end if;
  end loop;
end
$schedule$;

comment on function public.rebuild_clubs_all() is
  'Manual full rebuild compatibility entry point. Production pg_cron now runs each step independently to avoid a combined statement timeout.';

