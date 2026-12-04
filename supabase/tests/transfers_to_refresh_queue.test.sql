do $$
declare
  v_count integer;
begin
  select count(*) into v_count
    from public.transfers_to_refresh(600000, 0, 100);

  if v_count <> 2 or not exists (
    select 1
      from public.transfers_to_refresh(600000, 0, 100)
     where card_id = '10000000-0000-0000-0000-000000000001'::uuid
  ) or not exists (
    select 1
      from public.transfers_to_refresh(600000, 0, 100)
     where card_id = '10000000-0000-0000-0000-000000000005'::uuid
  ) then
    raise exception 'new-history queue must return eligible players without history; got % rows', v_count;
  end if;

  select count(*) into v_count
    from public.transfers_to_refresh(600000, 90, 100);

  if v_count <> 1 or not exists (
    select 1
      from public.transfers_to_refresh(600000, 90, 100)
     where card_id = '10000000-0000-0000-0000-000000000002'::uuid
  ) then
    raise exception 'stale-history queue must return only existing history older than 90 days; got % rows', v_count;
  end if;

  if exists (
    select 1
      from public.transfers_to_refresh(600000, 90, 100)
     where card_id in (
       '10000000-0000-0000-0000-000000000001'::uuid,
       '10000000-0000-0000-0000-000000000003'::uuid
     )
  ) then
    raise exception 'stale-history queue incorrectly returned a player without history or with fresh history';
  end if;
end;
$$;

-- A successful empty provider response is still a verified check and must
-- leave the first-time queue; a source failure is retryable only after backoff.
do $$
declare
  v_count integer;
  v_ok boolean;
begin
  select public.record_player_transfer_refresh('tm-new','no_transfers',0,200,null) into v_ok;
  if not v_ok then raise exception 'empty transfer check state was not recorded'; end if;
  if exists (
    select 1 from public.transfers_to_refresh(600000,0,100)
     where transfermarkt_id='tm-new'
  ) then
    raise exception 'verified empty transfer history was queued again immediately';
  end if;

  select public.record_player_transfer_refresh('tm-blocked','blocked',null,403,'source blocked') into v_ok;
  if not v_ok then raise exception 'blocked transfer attempt state was not recorded'; end if;
  if exists (
    select 1 from public.transfers_to_refresh(600000,0,100)
     where transfermarkt_id='tm-blocked'
  ) then
    raise exception 'blocked player bypassed source backoff';
  end if;

  update public.player_transfer_refresh_state
     set last_attempt_at=now()-interval '7 hours'
   where tm_player_id='tm-blocked';
  if not exists (
    select 1 from public.transfers_to_refresh(600000,0,100)
     where transfermarkt_id='tm-blocked'
  ) then
    raise exception 'blocked player did not become retryable after backoff';
  end if;

  select count(*) into v_count from public.club_rosters_to_refresh(100)
   where club_key in ('mapped-stale','mapped-new','unmapped-new');
  if v_count <> 3 then
    raise exception 'due roster queue must include stale, new mapped and new unmapped clubs; got %',v_count;
  end if;

  select public.record_club_roster_refresh('mapped-new','success',22,200,50000,null) into v_ok;
  if not v_ok then raise exception 'successful roster state was not recorded'; end if;
  if exists (
    select 1 from public.club_rosters_to_refresh(100) where club_key='mapped-new'
  ) then
    raise exception 'fresh roster was re-queued immediately';
  end if;

  select public.record_club_roster_refresh('mapped-stale','provider_blocked',null,403,0,'blocked') into v_ok;
  if not v_ok then raise exception 'blocked roster state was not recorded'; end if;
  if exists (
    select 1 from public.club_rosters_to_refresh(100) where club_key='mapped-stale'
  ) then
    raise exception 'blocked roster bypassed source backoff';
  end if;

  select public.record_club_roster_refresh('unmapped-new','no_bridge',null,null,null,'no independent bridge') into v_ok;
  if not v_ok then raise exception 'no-bridge roster state was not recorded'; end if;
  if exists (
    select 1 from public.club_rosters_to_refresh(100) where club_key='unmapped-new'
  ) then
    raise exception 'unmapped club was immediately re-queued';
  end if;
end $$;

do $$
begin
  if has_function_privilege('anon',
    'public.record_player_transfer_refresh(text,text,integer,integer,text)','EXECUTE') then
    raise exception 'anonymous user can update transfer refresh state';
  end if;
  if has_function_privilege('anon',
    'public.record_club_roster_refresh(text,text,integer,integer,integer,text)','EXECUTE') then
    raise exception 'anonymous user can update roster refresh state';
  end if;
  if not has_function_privilege('service_role',
    'public.record_player_transfer_refresh(text,text,integer,integer,text)','EXECUTE') then
    raise exception 'service_role cannot update transfer refresh state';
  end if;
end $$;
