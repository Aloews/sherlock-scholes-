-- Verify the same role transition used by the Vercel PostgreSQL pool.
-- The connection is authenticated as fd_app, not as the database owner.
DO $test$
BEGIN
  IF NOT pg_has_role('fd_app', 'fd_runtime', 'MEMBER') THEN
    RAISE EXCEPTION 'fd_app cannot SET ROLE fd_runtime';
  END IF;
END;
$test$;

-- Browser clients retain read access but cannot write any Alias lifecycle table.
DO $browser_roles$
DECLARE
  v_role text;
  v_table regclass;
BEGIN
  FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    FOREACH v_table IN ARRAY ARRAY[
      'public.rooms'::regclass,
      'public.teams'::regclass,
      'public.room_players'::regclass,
      'public.rounds'::regclass,
      'public.round_cards'::regclass,
      'public.scores'::regclass
    ] LOOP
      IF has_table_privilege(v_role, v_table, 'INSERT')
         OR has_table_privilege(v_role, v_table, 'UPDATE')
         OR has_table_privilege(v_role, v_table, 'DELETE') THEN
        RAISE EXCEPTION '% retains direct write access to %', v_role, v_table;
      END IF;
      IF NOT has_table_privilege(v_role, v_table, 'SELECT') THEN
        RAISE EXCEPTION '% lost required read access to %', v_role, v_table;
      END IF;
    END LOOP;
  END LOOP;
END;
$browser_roles$;

-- Legacy SECURITY DEFINER RPCs accepted a caller-supplied Telegram/player ID.
-- They must not remain callable by browser roles after the Rust cutover.
DO $legacy_alias_rpc$
DECLARE
  v_function regprocedure;
BEGIN
  FOREACH v_function IN ARRAY ARRAY[
    to_regprocedure('public.create_1v1_room(bigint, jsonb)'),
    to_regprocedure('public.create_team_room(bigint, jsonb)'),
    to_regprocedure('public.join_1v1_room(uuid, bigint)'),
    to_regprocedure('public.set_room_deck_filter(uuid, jsonb, text)'),
    to_regprocedure('public.end_round(uuid)'),
    to_regprocedure('public.pause_round(uuid, text)'),
    to_regprocedure('public.resume_round(uuid, text)'),
    to_regprocedure('public.sweep_stale_rooms(integer)'),
    to_regprocedure('public.award_room_stats(uuid)'),
    to_regprocedure('public.record_room_encounters(uuid)')
  ] LOOP
    IF v_function IS NOT NULL
       AND (
         has_function_privilege('anon', v_function, 'EXECUTE')
         OR has_function_privilege('authenticated', v_function, 'EXECUTE')
       ) THEN
      RAISE EXCEPTION 'browser role can execute legacy Alias RPC %', v_function;
    END IF;
  END LOOP;
END;
$legacy_alias_rpc$;

-- The Rust API is the only browser-facing execution path for invitations.
DO $alias_invite_runtime$
DECLARE
  v_function regprocedure;
BEGIN
  FOREACH v_function IN ARRAY ARRAY[
    to_regprocedure('public.invite_to_room(text, uuid, bigint)'),
    to_regprocedure('public.pending_room_invites(text)'),
    to_regprocedure('public.decline_room_invite(text, uuid)'),
    to_regprocedure('public.club_fans_to_invite(text, uuid, integer)')
  ] LOOP
    IF v_function IS NOT NULL
       AND NOT has_function_privilege('fd_runtime', v_function, 'EXECUTE') THEN
      RAISE EXCEPTION 'fd_runtime cannot execute invitation function %', v_function;
    END IF;
  END LOOP;
END;
$alias_invite_runtime$;

BEGIN;
SET LOCAL ROLE fd_app;
SET LOCAL ROLE fd_runtime;
DO $effective_role$
BEGIN
  IF current_user <> 'fd_runtime' THEN
    RAISE EXCEPTION 'expected fd_runtime after SET ROLE, got %', current_user;
  END IF;

  IF NOT has_column_privilege(current_user, 'public.rooms', 'status', 'UPDATE')
     OR NOT has_column_privilege(current_user, 'public.rooms', 'current_round_id', 'UPDATE')
     OR NOT has_column_privilege(current_user, 'public.rooms', 'started_at', 'UPDATE')
     OR NOT has_column_privilege(current_user, 'public.rooms', 'ended_at', 'UPDATE') THEN
    RAISE EXCEPTION 'fd_runtime is missing a required room lifecycle column grant';
  END IF;
  IF has_column_privilege(current_user, 'public.rooms', 'settings', 'UPDATE')
     OR has_table_privilege(current_user, 'public.rooms', 'INSERT') THEN
    RAISE EXCEPTION 'fd_runtime can write room columns outside the Rust lifecycle';
  END IF;
  IF NOT has_column_privilege(current_user, 'public.rounds', 'paused_at', 'UPDATE')
     OR NOT has_column_privilege(current_user, 'public.rounds', 'paused_ms', 'UPDATE')
     OR NOT has_column_privilege(current_user, 'public.round_cards', 'decided_at', 'UPDATE')
     OR NOT has_column_privilege(current_user, 'public.scores', 'points', 'UPDATE') THEN
    RAISE EXCEPTION 'fd_runtime is missing a required game lifecycle column grant';
  END IF;
  IF has_table_privilege(current_user, 'public.teams', 'UPDATE')
     OR has_table_privilege(current_user, 'public.room_players', 'UPDATE') THEN
    RAISE EXCEPTION 'fd_runtime can directly mutate lobby membership tables';
  END IF;
END;
$effective_role$;
ROLLBACK;
