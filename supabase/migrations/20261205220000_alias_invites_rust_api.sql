-- Grant the shared Rust runtime access to the existing Alias invitation
-- SECURITY DEFINER functions. They retain their Telegram initData checks and
-- business rules; this migration changes only the caller role for the new API.
--
-- Production may already have the invitation migrations installed. The
-- dedicated Rust/E2E database does not install every social feature migration,
-- so absence of those optional functions is allowed during the service chain.

DO $alias_invite_runtime_grants$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public'
       AND p.proname IN (
         'invite_to_room',
         'pending_room_invites',
         'decline_room_invite',
         'club_fans_to_invite'
       )
  ) AND NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fd_runtime') THEN
    RAISE EXCEPTION 'fd_runtime role must exist before granting Alias invitation functions';
  END IF;

  IF to_regprocedure('public.invite_to_room(text,uuid,bigint)') IS NOT NULL THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.invite_to_room(text,uuid,bigint) TO fd_runtime';
  END IF;
  IF to_regprocedure('public.pending_room_invites(text)') IS NOT NULL THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.pending_room_invites(text) TO fd_runtime';
  END IF;
  IF to_regprocedure('public.decline_room_invite(text,uuid)') IS NOT NULL THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.decline_room_invite(text,uuid) TO fd_runtime';
  END IF;
  IF to_regprocedure('public.club_fans_to_invite(text,uuid,integer)') IS NOT NULL THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.club_fans_to_invite(text,uuid,integer) TO fd_runtime';
  END IF;
END;
$alias_invite_runtime_grants$;
