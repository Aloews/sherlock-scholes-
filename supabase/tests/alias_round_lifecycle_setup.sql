-- Isolated schema fixture for the Alias round lifecycle SQL integration tests.
-- Run only in the dedicated sherlock_alias_test database created by CI.

DO $roles$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    CREATE ROLE anon NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    CREATE ROLE authenticated NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    CREATE ROLE service_role NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fd_app') THEN
    CREATE ROLE fd_app NOLOGIN;
  END IF;
END;
$roles$;

CREATE TABLE public.players (
  id BIGINT PRIMARY KEY,
  first_name TEXT NOT NULL
);

INSERT INTO public.players (id, first_name)
VALUES (7, 'Alias Host'), (8, 'Alias Guest'), (9, 'Alias Other');

CREATE OR REPLACE FUNCTION public.generate_room_code_text()
RETURNS TEXT
LANGUAGE SQL
VOLATILE
AS $body$
  SELECT upper(substr(md5(random()::text || clock_timestamp()::text), 1, 6));
$body$;

CREATE TABLE public.rooms (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT,
  host_id BIGINT,
  status TEXT NOT NULL DEFAULT 'waiting',
  settings JSONB NOT NULL DEFAULT '{"total_rounds": 3}'::jsonb,
  mode TEXT NOT NULL DEFAULT 'team',
  current_round_id UUID,
  started_at TIMESTAMPTZ,
  ended_at TIMESTAMPTZ
);

CREATE TABLE public.teams (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id UUID NOT NULL REFERENCES public.rooms(id),
  name TEXT,
  color TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE OR REPLACE FUNCTION public.sweep_stale_rooms(p_grace_seconds INT DEFAULT 120)
RETURNS TABLE (rounds_ended INT, rooms_finished INT)
LANGUAGE SQL SECURITY DEFINER SET search_path = public AS $$
  SELECT 0::INT, 0::INT
$$;

CREATE TABLE public.room_players (
  id UUID NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  room_id UUID NOT NULL REFERENCES public.rooms(id),
  player_id BIGINT NOT NULL,
  team_id UUID,
  joined_at TIMESTAMPTZ DEFAULT now(),
  PRIMARY KEY (room_id, player_id)
);

CREATE TABLE public.rounds (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id UUID NOT NULL REFERENCES public.rooms(id),
  team_id UUID NOT NULL,
  round_number INTEGER NOT NULL,
  status TEXT NOT NULL,
  ended_at TIMESTAMPTZ,
  explainer_id BIGINT,
  paused_at TIMESTAMPTZ,
  paused_ms INTEGER NOT NULL DEFAULT 0,
  started_at TIMESTAMPTZ,
  time_seconds INTEGER NOT NULL DEFAULT 60
);

CREATE TABLE public.cards (
  id UUID PRIMARY KEY,
  active BOOLEAN NOT NULL DEFAULT true,
  test_scope TEXT NOT NULL DEFAULT 'default'
);

CREATE OR REPLACE FUNCTION public.pick_random_cards(
  p_filter JSONB,
  p_count INTEGER DEFAULT 50,
  p_init_data TEXT DEFAULT NULL
) RETURNS SETOF public.cards
LANGUAGE SQL STABLE
AS $$
  SELECT *
    FROM public.cards
   WHERE active
     AND (p_filter ->> 'test_scope' IS NULL OR test_scope = p_filter ->> 'test_scope')
   ORDER BY id
   LIMIT greatest(coalesce(p_count, 50), 1);
$$;

CREATE TABLE public.round_cards (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  round_id UUID NOT NULL REFERENCES public.rounds(id),
  card_id UUID NOT NULL DEFAULT gen_random_uuid(),
  card_order INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL
);

CREATE TABLE public.scores (
  room_id UUID NOT NULL REFERENCES public.rooms(id),
  team_id UUID NOT NULL,
  round_id UUID NOT NULL REFERENCES public.rounds(id),
  points INTEGER NOT NULL,
  UNIQUE (team_id, round_id)
);

-- Match the live Alias foreign-key graph, including the restrictive team
-- references that make deleting a team with saved rounds/scores invalid.
ALTER TABLE public.rooms
  ADD CONSTRAINT rooms_host_id_fkey
    FOREIGN KEY (host_id) REFERENCES public.players(id),
  ADD CONSTRAINT fk_rooms_current_round
    FOREIGN KEY (current_round_id) REFERENCES public.rounds(id);

ALTER TABLE public.teams
  ADD CONSTRAINT teams_room_id_fkey
    FOREIGN KEY (room_id) REFERENCES public.rooms(id) ON DELETE CASCADE;

ALTER TABLE public.room_players
  ADD CONSTRAINT room_players_player_id_fkey
    FOREIGN KEY (player_id) REFERENCES public.players(id),
  ADD CONSTRAINT room_players_room_id_fkey
    FOREIGN KEY (room_id) REFERENCES public.rooms(id) ON DELETE CASCADE,
  ADD CONSTRAINT room_players_team_id_fkey
    FOREIGN KEY (team_id) REFERENCES public.teams(id);

ALTER TABLE public.rounds
  ADD CONSTRAINT rounds_explainer_id_fkey
    FOREIGN KEY (explainer_id) REFERENCES public.players(id),
  ADD CONSTRAINT rounds_room_id_fkey
    FOREIGN KEY (room_id) REFERENCES public.rooms(id) ON DELETE CASCADE,
  ADD CONSTRAINT rounds_team_id_fkey
    FOREIGN KEY (team_id) REFERENCES public.teams(id);

ALTER TABLE public.round_cards
  ADD CONSTRAINT round_cards_card_id_fkey
    FOREIGN KEY (card_id) REFERENCES public.cards(id);

ALTER TABLE public.scores
  ADD CONSTRAINT scores_room_id_fkey
    FOREIGN KEY (room_id) REFERENCES public.rooms(id) ON DELETE CASCADE,
  ADD CONSTRAINT scores_team_id_fkey
    FOREIGN KEY (team_id) REFERENCES public.teams(id);

-- Deterministic stand-in for Supabase's Telegram initData validator.
-- It is deliberately limited to fixture identities and is created only in
-- this disposable CI database; production migrations and auth are untouched.
CREATE OR REPLACE FUNCTION public.tg_validate_init_data(p_init_data TEXT)
RETURNS BIGINT
LANGUAGE SQL
IMMUTABLE
AS $$
  SELECT CASE p_init_data
    WHEN 'valid-explainer' THEN 7::BIGINT
    WHEN 'valid-other' THEN 8::BIGINT
    ELSE NULL
  END;
$$;

-- Mirror the permissive browser ACL/RLS that exists in Production before
-- the Rust cutover. The 0019 migration and alias_runtime_role.test.sql must
-- prove that these direct writes are actually revoked, while reads survive.
GRANT USAGE ON SCHEMA public TO anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.rooms TO anon, authenticated;
GRANT SELECT, INSERT, DELETE ON public.teams TO anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.room_players TO anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.rounds TO anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.round_cards TO anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.scores TO anon, authenticated;

ALTER TABLE public.rooms ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.teams ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.room_players ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rounds ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.round_cards ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.scores ENABLE ROW LEVEL SECURITY;

CREATE POLICY rooms_public_select ON public.rooms
  FOR SELECT TO anon, authenticated USING (true);
CREATE POLICY rooms_public_insert ON public.rooms
  FOR INSERT TO anon, authenticated WITH CHECK (true);
CREATE POLICY rooms_public_update ON public.rooms
  FOR UPDATE TO anon, authenticated USING (true) WITH CHECK (true);

CREATE POLICY teams_public_select ON public.teams
  FOR SELECT TO anon, authenticated USING (true);
CREATE POLICY teams_public_insert ON public.teams
  FOR INSERT TO anon, authenticated WITH CHECK (true);
CREATE POLICY teams_public_delete ON public.teams
  FOR DELETE TO anon, authenticated USING (true);

CREATE POLICY room_players_public_select ON public.room_players
  FOR SELECT TO anon, authenticated USING (true);
CREATE POLICY room_players_public_insert ON public.room_players
  FOR INSERT TO anon, authenticated WITH CHECK (true);
CREATE POLICY room_players_public_update ON public.room_players
  FOR UPDATE TO anon, authenticated USING (true) WITH CHECK (true);
CREATE POLICY room_players_public_delete ON public.room_players
  FOR DELETE TO anon, authenticated USING (true);

CREATE POLICY rounds_public_select ON public.rounds
  FOR SELECT TO anon, authenticated USING (true);
CREATE POLICY rounds_public_insert ON public.rounds
  FOR INSERT TO anon, authenticated WITH CHECK (true);
CREATE POLICY rounds_public_update ON public.rounds
  FOR UPDATE TO anon, authenticated USING (true) WITH CHECK (true);

CREATE POLICY round_cards_public_select ON public.round_cards
  FOR SELECT TO anon, authenticated USING (true);
CREATE POLICY round_cards_public_insert ON public.round_cards
  FOR INSERT TO anon, authenticated WITH CHECK (true);
CREATE POLICY round_cards_public_update ON public.round_cards
  FOR UPDATE TO anon, authenticated USING (true) WITH CHECK (true);

CREATE POLICY scores_public_select ON public.scores
  FOR SELECT TO anon, authenticated USING (true);
CREATE POLICY scores_public_insert ON public.scores
  FOR INSERT TO anon, authenticated WITH CHECK (true);
CREATE POLICY scores_public_update ON public.scores
  FOR UPDATE TO anon, authenticated USING (true) WITH CHECK (true);
