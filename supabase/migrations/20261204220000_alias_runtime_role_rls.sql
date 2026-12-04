-- Give the Rust Alias API its own transaction-local, Telegram-scoped database
-- context. The API must never execute Alias SQL as the privileged pool login.
--
-- Existing anon/authenticated policies are deliberately unchanged. This adds a
-- narrower policy set for fd_runtime, whose GUC is set only after the Rust
-- Telegram verifier has produced the identity.

DO $alias_runtime$
BEGIN
  IF to_regclass('public.rooms') IS NULL
     OR to_regclass('public.room_players') IS NULL
     OR to_regclass('public.teams') IS NULL
     OR to_regclass('public.rounds') IS NULL
     OR to_regclass('public.round_cards') IS NULL
     OR to_regclass('public.scores') IS NULL
     OR to_regclass('public.cards') IS NULL THEN
    RAISE NOTICE 'Alias tables are not installed; skipping Alias runtime policies';
    RETURN;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fd_runtime') THEN
    EXECUTE 'CREATE ROLE fd_runtime NOLOGIN NOSUPERUSER NOBYPASSRLS';
  END IF;

  -- The Vercel pool connects as fd_app; it may switch into the non-login
  -- restricted runtime role only after the Rust Telegram verifier accepts
  -- the request. This membership is absent on preview projects that do not
  -- define fd_app and is therefore deliberately conditional.
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fd_app') THEN
    EXECUTE 'GRANT fd_runtime TO fd_app';
  END IF;

  EXECUTE $function$
    CREATE OR REPLACE FUNCTION public.alias_current_telegram_id()
    RETURNS bigint
    LANGUAGE sql
    STABLE
    SET search_path = pg_catalog
    AS $body$
      SELECT NULLIF(current_setting('fd.telegram_id', true), '')::bigint
    $body$
  $function$;

  EXECUTE $function$
    CREATE OR REPLACE FUNCTION public.alias_lock_room_member(p_room_id uuid)
    RETURNS boolean
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path = pg_catalog, public, pg_temp
    AS $body$
    DECLARE
      v_telegram_id bigint;
    BEGIN
      v_telegram_id := public.alias_current_telegram_id();
      IF v_telegram_id IS NULL THEN
        RETURN false;
      END IF;

      PERFORM 1
        FROM public.room_players AS rp
       WHERE rp.room_id = p_room_id
         AND rp.player_id = v_telegram_id
       FOR KEY SHARE;

      RETURN FOUND;
    END
    $body$
  $function$;

  EXECUTE $function$
    CREATE OR REPLACE FUNCTION public.alias_lock_room_plan(p_room_id uuid)
    RETURNS boolean
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path = pg_catalog, public, pg_temp
    AS $body$
    DECLARE
      v_host_id bigint;
    BEGIN
      SELECT ro.host_id
        INTO v_host_id
        FROM public.rooms AS ro
       WHERE ro.id = p_room_id
         AND ro.status = 'waiting'
       FOR UPDATE;

      IF NOT FOUND OR v_host_id IS DISTINCT FROM public.alias_current_telegram_id() THEN
        RETURN false;
      END IF;

      -- Match lobby departure order (room_players before teams) to avoid
      -- deadlocks while a member leaves a 1v1 room during game start.
      PERFORM 1
        FROM public.room_players AS rp
       WHERE rp.room_id = p_room_id
       ORDER BY rp.joined_at NULLS FIRST, rp.player_id
       FOR UPDATE;

      PERFORM 1
        FROM public.teams AS t
       WHERE t.room_id = p_room_id
       ORDER BY t.created_at, t.id
       FOR UPDATE;

      RETURN true;
    END
    $body$
  $function$;

  EXECUTE $function$
    CREATE OR REPLACE FUNCTION public.alias_is_room_member(
      p_room_id uuid,
      p_telegram_id bigint
    )
    RETURNS boolean
    LANGUAGE sql
    STABLE
    SECURITY DEFINER
    SET search_path = pg_catalog, public, pg_temp
    AS $body$
      SELECT p_telegram_id IS NOT NULL AND EXISTS (
        SELECT 1
          FROM public.room_players AS rp
         WHERE rp.room_id = p_room_id
           AND rp.player_id = p_telegram_id
      )
    $body$
  $function$;

  EXECUTE $function$
    CREATE OR REPLACE FUNCTION public.alias_is_room_host(
      p_room_id uuid,
      p_telegram_id bigint
    )
    RETURNS boolean
    LANGUAGE sql
    STABLE
    SECURITY DEFINER
    SET search_path = pg_catalog, public, pg_temp
    AS $body$
      SELECT p_telegram_id IS NOT NULL AND EXISTS (
        SELECT 1
          FROM public.rooms AS ro
         WHERE ro.id = p_room_id
           AND ro.host_id = p_telegram_id
      )
    $body$
  $function$;

  EXECUTE 'REVOKE ALL ON FUNCTION public.alias_current_telegram_id() FROM PUBLIC, anon, authenticated, service_role';
  EXECUTE 'REVOKE ALL ON FUNCTION public.alias_lock_room_member(uuid) FROM PUBLIC, anon, authenticated, service_role';
  EXECUTE 'REVOKE ALL ON FUNCTION public.alias_lock_room_plan(uuid) FROM PUBLIC, anon, authenticated, service_role';
  EXECUTE 'REVOKE ALL ON FUNCTION public.alias_is_room_member(uuid, bigint) FROM PUBLIC, anon, authenticated, service_role';
  EXECUTE 'REVOKE ALL ON FUNCTION public.alias_is_room_host(uuid, bigint) FROM PUBLIC, anon, authenticated, service_role';
  EXECUTE 'GRANT EXECUTE ON FUNCTION public.alias_current_telegram_id() TO fd_runtime';
  EXECUTE 'GRANT EXECUTE ON FUNCTION public.alias_lock_room_member(uuid) TO fd_runtime';
  EXECUTE 'GRANT EXECUTE ON FUNCTION public.alias_lock_room_plan(uuid) TO fd_runtime';
  EXECUTE 'GRANT EXECUTE ON FUNCTION public.alias_is_room_member(uuid, bigint) TO fd_runtime';
  EXECUTE 'GRANT EXECUTE ON FUNCTION public.alias_is_room_host(uuid, bigint) TO fd_runtime';

  EXECUTE 'GRANT USAGE ON SCHEMA public TO fd_runtime';
  EXECUTE 'GRANT SELECT ON public.rooms, public.teams, public.room_players, public.rounds, public.round_cards, public.scores, public.cards TO fd_runtime';
  EXECUTE 'GRANT INSERT ON public.rounds, public.round_cards, public.scores TO fd_runtime';
  EXECUTE 'GRANT UPDATE ON public.rooms, public.rounds, public.round_cards, public.scores TO fd_runtime';
  EXECUTE 'GRANT DELETE ON public.round_cards TO fd_runtime';
  EXECUTE 'GRANT EXECUTE ON FUNCTION public.pick_random_cards(jsonb, integer, text) TO fd_runtime';
  IF to_regprocedure('public.cards_matching(jsonb)') IS NOT NULL THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.cards_matching(jsonb) TO fd_runtime';
  END IF;

  EXECUTE 'ALTER TABLE public.rooms ENABLE ROW LEVEL SECURITY';
  EXECUTE 'ALTER TABLE public.teams ENABLE ROW LEVEL SECURITY';
  EXECUTE 'ALTER TABLE public.room_players ENABLE ROW LEVEL SECURITY';
  EXECUTE 'ALTER TABLE public.rounds ENABLE ROW LEVEL SECURITY';
  EXECUTE 'ALTER TABLE public.round_cards ENABLE ROW LEVEL SECURITY';
  EXECUTE 'ALTER TABLE public.scores ENABLE ROW LEVEL SECURITY';
  EXECUTE 'ALTER TABLE public.cards ENABLE ROW LEVEL SECURITY';

  EXECUTE 'DROP POLICY IF EXISTS alias_runtime_rooms_select ON public.rooms';
  EXECUTE 'CREATE POLICY alias_runtime_rooms_select ON public.rooms FOR SELECT TO fd_runtime USING (host_id = public.alias_current_telegram_id() OR public.alias_is_room_member(id, public.alias_current_telegram_id()))';
  EXECUTE 'DROP POLICY IF EXISTS alias_runtime_rooms_update ON public.rooms';
  EXECUTE 'CREATE POLICY alias_runtime_rooms_update ON public.rooms FOR UPDATE TO fd_runtime USING (public.alias_is_room_member(id, public.alias_current_telegram_id())) WITH CHECK (public.alias_is_room_member(id, public.alias_current_telegram_id()))';

  EXECUTE 'DROP POLICY IF EXISTS alias_runtime_teams_select ON public.teams';
  EXECUTE 'CREATE POLICY alias_runtime_teams_select ON public.teams FOR SELECT TO fd_runtime USING (public.alias_is_room_member(room_id, public.alias_current_telegram_id()))';

  EXECUTE 'DROP POLICY IF EXISTS alias_runtime_room_players_select ON public.room_players';
  EXECUTE 'CREATE POLICY alias_runtime_room_players_select ON public.room_players FOR SELECT TO fd_runtime USING (public.alias_is_room_member(room_id, public.alias_current_telegram_id()))';

  EXECUTE 'DROP POLICY IF EXISTS alias_runtime_rounds_select ON public.rounds';
  EXECUTE 'CREATE POLICY alias_runtime_rounds_select ON public.rounds FOR SELECT TO fd_runtime USING (public.alias_is_room_member(room_id, public.alias_current_telegram_id()))';
  EXECUTE 'DROP POLICY IF EXISTS alias_runtime_rounds_insert ON public.rounds';
  EXECUTE 'CREATE POLICY alias_runtime_rounds_insert ON public.rounds FOR INSERT TO fd_runtime WITH CHECK (public.alias_is_room_host(room_id, public.alias_current_telegram_id()))';
  EXECUTE 'DROP POLICY IF EXISTS alias_runtime_rounds_update ON public.rounds';
  EXECUTE 'CREATE POLICY alias_runtime_rounds_update ON public.rounds FOR UPDATE TO fd_runtime USING (public.alias_is_room_member(room_id, public.alias_current_telegram_id())) WITH CHECK (public.alias_is_room_member(room_id, public.alias_current_telegram_id()))';

  EXECUTE 'DROP POLICY IF EXISTS alias_runtime_round_cards_select ON public.round_cards';
  EXECUTE 'CREATE POLICY alias_runtime_round_cards_select ON public.round_cards FOR SELECT TO fd_runtime USING (EXISTS (SELECT 1 FROM public.rounds r WHERE r.id = round_id AND public.alias_is_room_member(r.room_id, public.alias_current_telegram_id())))';
  EXECUTE 'DROP POLICY IF EXISTS alias_runtime_round_cards_insert ON public.round_cards';
  EXECUTE 'CREATE POLICY alias_runtime_round_cards_insert ON public.round_cards FOR INSERT TO fd_runtime WITH CHECK (EXISTS (SELECT 1 FROM public.rounds r WHERE r.id = round_id AND public.alias_is_room_member(r.room_id, public.alias_current_telegram_id())))';
  EXECUTE 'DROP POLICY IF EXISTS alias_runtime_round_cards_update ON public.round_cards';
  EXECUTE 'CREATE POLICY alias_runtime_round_cards_update ON public.round_cards FOR UPDATE TO fd_runtime USING (EXISTS (SELECT 1 FROM public.rounds r WHERE r.id = round_id AND public.alias_is_room_member(r.room_id, public.alias_current_telegram_id()))) WITH CHECK (EXISTS (SELECT 1 FROM public.rounds r WHERE r.id = round_id AND public.alias_is_room_member(r.room_id, public.alias_current_telegram_id())))';
  EXECUTE 'DROP POLICY IF EXISTS alias_runtime_round_cards_delete ON public.round_cards';
  EXECUTE 'CREATE POLICY alias_runtime_round_cards_delete ON public.round_cards FOR DELETE TO fd_runtime USING (EXISTS (SELECT 1 FROM public.rounds r WHERE r.id = round_id AND public.alias_is_room_member(r.room_id, public.alias_current_telegram_id())))';

  EXECUTE 'DROP POLICY IF EXISTS alias_runtime_scores_select ON public.scores';
  EXECUTE 'CREATE POLICY alias_runtime_scores_select ON public.scores FOR SELECT TO fd_runtime USING (public.alias_is_room_member(room_id, public.alias_current_telegram_id()))';
  EXECUTE 'DROP POLICY IF EXISTS alias_runtime_scores_insert ON public.scores';
  EXECUTE 'CREATE POLICY alias_runtime_scores_insert ON public.scores FOR INSERT TO fd_runtime WITH CHECK (public.alias_is_room_member(room_id, public.alias_current_telegram_id()))';
  EXECUTE 'DROP POLICY IF EXISTS alias_runtime_scores_update ON public.scores';
  EXECUTE 'CREATE POLICY alias_runtime_scores_update ON public.scores FOR UPDATE TO fd_runtime USING (public.alias_is_room_member(room_id, public.alias_current_telegram_id())) WITH CHECK (public.alias_is_room_member(room_id, public.alias_current_telegram_id()))';

  EXECUTE 'DROP POLICY IF EXISTS alias_runtime_cards_select ON public.cards';
  EXECUTE 'CREATE POLICY alias_runtime_cards_select ON public.cards FOR SELECT TO fd_runtime USING (active = true)';

  IF to_regclass('public.card_current_club') IS NOT NULL THEN
    EXECUTE 'GRANT SELECT ON public.card_current_club TO fd_runtime';
    EXECUTE 'ALTER TABLE public.card_current_club ENABLE ROW LEVEL SECURITY';
    EXECUTE 'DROP POLICY IF EXISTS alias_runtime_card_current_club_select ON public.card_current_club';
    EXECUTE 'CREATE POLICY alias_runtime_card_current_club_select ON public.card_current_club FOR SELECT TO fd_runtime USING (true)';
  END IF;

  IF to_regprocedure('public.deck_sanitize_filter(jsonb, text)') IS NOT NULL THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.deck_sanitize_filter(jsonb, text) TO fd_runtime';
  END IF;
  IF to_regprocedure('public.tg_is_pro(text)') IS NOT NULL THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.tg_is_pro(text) TO fd_runtime';
  END IF;
  IF to_regprocedure('public.pro_only_tags()') IS NOT NULL THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.pro_only_tags() TO fd_runtime';
  END IF;
  IF to_regprocedure('public.collection_views(bigint, jsonb, text)') IS NOT NULL THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.collection_views(bigint, jsonb, text) TO fd_runtime';
  END IF;
  IF to_regprocedure('public.tg_validate_init_data(text)') IS NOT NULL THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.tg_validate_init_data(text) TO fd_runtime';
  END IF;
END;
$alias_runtime$;
