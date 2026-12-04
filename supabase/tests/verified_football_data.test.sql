\set ON_ERROR_STOP on
do $$
declare
  v_entries jsonb;
  v_snapshot jsonb;
  v_id bigint;
  v_total integer;
  v_groups integer;
  v_before integer;
  v_after integer;
  v_count integer;
  v_top uuid;
  v_group_count integer;
begin
  select jsonb_agg(jsonb_build_object(
    'team_id', i::text,
    'team_name', 'Club ' || i::text,
    'place', i,
    'played', 3,
    'wins', 2,
    'draws', 0,
    'losses', 1,
    'goals_for', 5,
    'goals_against', 2,
    'goal_diff', 3,
    'points', 6,
    'form', 'WDL',
    'crest_url', null
  ) order by i)
  into v_entries from generate_series(1,20) i;

  v_snapshot := jsonb_build_object(
    'season_year', 2026,
    'season_display_name', '2026/27',
    'groups', jsonb_build_array(jsonb_build_object(
      'group_key','overall','group_name','Overall','entries',v_entries
    ))
  );
  select snapshot_id,total_teams,group_count into v_id,v_total,v_groups
    from public.apply_verified_espn_standings('soccer_epl',v_snapshot);
  if v_total <> 20 or v_groups <> 1 then raise exception 'valid EPL snapshot not accepted'; end if;

  select count(*) into v_count from public.league_list('en',100)
   where tournament='English Premier League' and teams=20 and matches=30;
  if v_count <> 1 then raise exception 'league_list did not read the verified provider snapshot'; end if;

  select count(*) into v_count from public.verified_league_table('Англия. Премьер-лига','ru');
  if v_count <> 20 then raise exception 'verified table row count mismatch'; end if;
  select count(*) into v_count from public.league_table('Англия. Премьер-лига','ru');
  if v_count <> 20 then raise exception 'legacy compatibility endpoint is not backed by verified standings'; end if;
  if (select count(*) from public.verified_league_table('Англия. Премьер-лига','ru')
       where club_key='club-1') <> 1 then
    raise exception 'exact canonical club match was not resolved';
  end if;
  if (select count(*) from public.verified_league_table('Англия. Премьер-лига','ru')
       where group_name is not null) <> 0 then
    raise exception 'single-group table should not show a conference label';
  end if;

  select count(*) into v_before from public.espn_standings_snapshot where sport_key='soccer_epl';
  v_snapshot := jsonb_set(v_snapshot,'{groups,0,entries,0,played}','4'::jsonb);
  begin
    perform * from public.apply_verified_espn_standings('soccer_epl',v_snapshot);
    raise exception 'invalid W-D-L snapshot was unexpectedly accepted';
  exception when others then
    if sqlerrm = 'invalid W-D-L snapshot was unexpectedly accepted' then raise; end if;
  end;
  select count(*) into v_after from public.espn_standings_snapshot where sport_key='soccer_epl';
  if v_after <> v_before then raise exception 'rejected snapshot changed published data'; end if;

  -- Two conferences remain two separate tables. The same place numbers are
  -- valid in different groups and the API returns group headings to the UI.
  select jsonb_agg(jsonb_build_object(
    'team_id', (100+i)::text, 'team_name', 'MLS Club '||i::text, 'place', i,
    'played', 2, 'wins', 1, 'draws', 0, 'losses', 1, 'goals_for', 3,
    'goals_against', 2, 'goal_diff', 1, 'points', 3, 'form', 'WL'
  ) order by i) into v_entries from generate_series(1,4) i;
  v_snapshot := jsonb_build_object('season_year',2026,'season_display_name','2026',
    'groups',jsonb_build_array(
      jsonb_build_object('group_key','east','group_name','Eastern','entries',v_entries)
    ));
  select jsonb_agg(jsonb_build_object(
    'team_id',(200+i)::text,'team_name','MLS West '||i::text,'place',i,
    'played',2,'wins',1,'draws',0,'losses',1,'goals_for',3,
    'goals_against',2,'goal_diff',1,'points',3,'form','WL'
  ) order by i) into v_entries from generate_series(1,4) i;
  v_snapshot := jsonb_set(v_snapshot,'{groups}',(
    v_snapshot->'groups' || jsonb_build_array(
      jsonb_build_object('group_key','west','group_name','Western','entries',v_entries)
    )
  ));
  perform * from public.apply_verified_espn_standings('soccer_usa_mls',v_snapshot);
  select count(distinct group_name) into v_group_count
    from public.verified_league_table('США. MLS','ru');
  if v_group_count <> 2 then raise exception 'competition groups were merged or lost'; end if;
  if (select count(*) from public.league_table('США. MLS','ru')) <> 0 then
    raise exception 'legacy single-table API flattened a multi-group competition';
  end if;

  insert into public.cards(id,name,name_en,category,active,country,position_ru,tags,fame) values
    ('00000000-0000-0000-0000-000000000001','Forward A','Forward A','player',true,'FR','Нападающий',array['men'],90),
    ('00000000-0000-0000-0000-000000000002','Forward B','Forward B','player',true,'FR','Нападающий',array['men'],80),
    ('00000000-0000-0000-0000-000000000003','Forward C','Forward C','player',true,'FR','Нападающий',array['men'],70),
    ('00000000-0000-0000-0000-000000000004','French Defender','French Defender','player',true,'FR','Защитник',array['men'],95),
    ('00000000-0000-0000-0000-000000000005','Brazil Forward','Brazil Forward','player',true,'BR','Нападающий',array['men'],99);
  insert into public.player_season_stat(tm_player_id,season_id,competition_id,club_id,card_id,apps,minutes,goals,assists) values
    ('1',2009,'FR1','a','00000000-0000-0000-0000-000000000001',30,2500,21,6),
    ('2',2009,'FR1','b','00000000-0000-0000-0000-000000000002',32,2700,17,8),
    ('3',2009,'FR1','c','00000000-0000-0000-0000-000000000003',20,1600,12,4),
    ('4',2009,'FR1','d','00000000-0000-0000-0000-000000000004',30,2500,35,3),
    ('5',2009,'FR1','e','00000000-0000-0000-0000-000000000005',30,2500,50,5);
  -- A French U17 international appearance with many goals must not pollute
  -- a senior club-performance ranking for the same player.
  insert into public.player_season_stat(tm_player_id,season_id,competition_id,club_id,card_id,apps,minutes,goals,assists) values
    ('1',2009,'YTH','national-u17','00000000-0000-0000-0000-000000000001',10,800,99,1);
  select card_id into v_top
    from public.rank_player_season_performance(2009,2009,array['FR'],'forward',null,false,100)
   order by goals desc limit 1;
  if v_top <> '00000000-0000-0000-0000-000000000001'::uuid then
    raise exception 'season goals ranking did not return the expected leading canonical card';
  end if;
  select count(*) into v_count
    from public.rank_player_season_performance(2009,2009,array['FR'],'forward',null,false,100);
  if v_count <> 3 then raise exception 'country/position constraints leaked unrelated cards'; end if;
  if (select goals from public.rank_player_season_performance(2009,2009,array['FR'],'forward',null,false,100)
      where card_id='00000000-0000-0000-0000-000000000001') <> 21 then
    raise exception 'youth national-team or youth competition goals polluted senior club ranking';
  end if;
end $$;

do $$
begin
  if has_function_privilege('anon',
    'public.apply_verified_espn_standings(text,jsonb)','EXECUTE') then
    raise exception 'anonymous user can publish provider snapshots';
  end if;
  if has_function_privilege('anon',
    'public.rank_player_season_performance(integer,integer,text[],text,text,boolean,integer)','EXECUTE') then
    raise exception 'anonymous user can query privileged season ranking RPC';
  end if;
  if not has_function_privilege('service_role',
    'public.apply_verified_espn_standings(text,jsonb)','EXECUTE') then
    raise exception 'service_role cannot publish provider snapshots';
  end if;
end $$;
