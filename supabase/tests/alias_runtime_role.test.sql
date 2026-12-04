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
END;
$effective_role$;
ROLLBACK;
