-- Verify the same role transition used by the Vercel PostgreSQL pool.
-- The connection is authenticated as fd_app, not as the database owner.
DO $test$
BEGIN
  IF NOT pg_has_role('fd_app', 'fd_runtime', 'MEMBER') THEN
    RAISE EXCEPTION 'fd_app cannot SET ROLE fd_runtime';
  END IF;
END;
$test$;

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
