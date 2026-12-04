-- Verify the conditional UPSERT contract used by the club cache rebuilds:
-- unchanged facts must not rewrite fetched_at; changed facts must be persisted.
BEGIN;

CREATE TEMP TABLE club_match_guard_test (
  match_date date NOT NULL,
  home_key text NOT NULL,
  away_key text NOT NULL,
  tournament text,
  home_team text NOT NULL,
  away_team text NOT NULL,
  home_score smallint,
  away_score smallint,
  fetched_at timestamptz NOT NULL,
  PRIMARY KEY (match_date, home_key, away_key)
);

INSERT INTO club_match_guard_test VALUES
  ('2026-01-01','home','away','League','Home FC','Away FC',1,0,'2000-01-01 00:00:00+00');

DO $$
DECLARE
  v_before timestamptz;
  v_after timestamptz;
BEGIN
  SELECT fetched_at INTO v_before FROM club_match_guard_test;
  INSERT INTO club_match_guard_test VALUES
    ('2026-01-01','home','away','League','Home FC','Away FC',1,0,now())
  ON CONFLICT (match_date, home_key, away_key) DO UPDATE SET
    tournament = EXCLUDED.tournament,
    home_team = EXCLUDED.home_team,
    away_team = EXCLUDED.away_team,
    home_score = EXCLUDED.home_score,
    away_score = EXCLUDED.away_score,
    fetched_at = now()
  WHERE (club_match_guard_test.tournament, club_match_guard_test.home_team,
         club_match_guard_test.away_team, club_match_guard_test.home_score,
         club_match_guard_test.away_score)
    IS DISTINCT FROM
        (EXCLUDED.tournament, EXCLUDED.home_team, EXCLUDED.away_team,
         EXCLUDED.home_score, EXCLUDED.away_score);
  SELECT fetched_at INTO v_after FROM club_match_guard_test;
  IF v_after IS DISTINCT FROM v_before THEN
    RAISE EXCEPTION 'unchanged club_match facts unexpectedly rewrote fetched_at';
  END IF;

  INSERT INTO club_match_guard_test VALUES
    ('2026-01-01','home','away','League','Home FC','Away FC',2,0,now())
  ON CONFLICT (match_date, home_key, away_key) DO UPDATE SET
    tournament = EXCLUDED.tournament,
    home_team = EXCLUDED.home_team,
    away_team = EXCLUDED.away_team,
    home_score = EXCLUDED.home_score,
    away_score = EXCLUDED.away_score,
    fetched_at = now()
  WHERE (club_match_guard_test.tournament, club_match_guard_test.home_team,
         club_match_guard_test.away_team, club_match_guard_test.home_score,
         club_match_guard_test.away_score)
    IS DISTINCT FROM
        (EXCLUDED.tournament, EXCLUDED.home_team, EXCLUDED.away_team,
         EXCLUDED.home_score, EXCLUDED.away_score);
  SELECT fetched_at INTO v_after FROM club_match_guard_test;
  IF (SELECT home_score FROM club_match_guard_test) <> 2 OR v_after = v_before THEN
    RAISE EXCEPTION 'changed club_match facts were not persisted';
  END IF;
END
$$;

CREATE TEMP TABLE club_squad_guard_test (
  club_key text NOT NULL,
  card_id integer NOT NULL,
  joined_at date,
  left_at date,
  source text NOT NULL,
  fetched_at timestamptz NOT NULL,
  PRIMARY KEY (club_key, card_id)
);

INSERT INTO club_squad_guard_test VALUES
  ('club',1,NULL,NULL,'wikidata','2000-01-01 00:00:00+00');

DO $$
DECLARE
  v_before timestamptz;
  v_after timestamptz;
BEGIN
  SELECT fetched_at INTO v_before FROM club_squad_guard_test;
  INSERT INTO club_squad_guard_test VALUES
    ('club',1,NULL,NULL,'matches',now())
  ON CONFLICT (club_key, card_id) DO UPDATE SET
    left_at = NULL,
    joined_at = coalesce(club_squad_guard_test.joined_at, EXCLUDED.joined_at),
    source = CASE WHEN club_squad_guard_test.source = 'wikidata'
                  THEN 'wikidata' ELSE EXCLUDED.source END,
    fetched_at = now()
  WHERE (club_squad_guard_test.left_at, club_squad_guard_test.joined_at,
         club_squad_guard_test.source)
    IS DISTINCT FROM
        (NULL::date,
         coalesce(club_squad_guard_test.joined_at, EXCLUDED.joined_at),
         CASE WHEN club_squad_guard_test.source = 'wikidata'
              THEN 'wikidata' ELSE EXCLUDED.source END);
  SELECT fetched_at INTO v_after FROM club_squad_guard_test;
  IF v_after IS DISTINCT FROM v_before THEN
    RAISE EXCEPTION 'unchanged club_squad facts unexpectedly rewrote fetched_at';
  END IF;

  INSERT INTO club_squad_guard_test VALUES
    ('club',1,'2026-01-02',NULL,'matches',now())
  ON CONFLICT (club_key, card_id) DO UPDATE SET
    left_at = NULL,
    joined_at = coalesce(club_squad_guard_test.joined_at, EXCLUDED.joined_at),
    source = CASE WHEN club_squad_guard_test.source = 'wikidata'
                  THEN 'wikidata' ELSE EXCLUDED.source END,
    fetched_at = now()
  WHERE (club_squad_guard_test.left_at, club_squad_guard_test.joined_at,
         club_squad_guard_test.source)
    IS DISTINCT FROM
        (NULL::date,
         coalesce(club_squad_guard_test.joined_at, EXCLUDED.joined_at),
         CASE WHEN club_squad_guard_test.source = 'wikidata'
              THEN 'wikidata' ELSE EXCLUDED.source END);
  SELECT fetched_at INTO v_after FROM club_squad_guard_test;
  IF (SELECT joined_at FROM club_squad_guard_test) IS DISTINCT FROM DATE '2026-01-02'
     OR (SELECT source FROM club_squad_guard_test) <> 'wikidata'
     OR v_after = v_before THEN
    RAISE EXCEPTION 'changed club_squad facts were not persisted or wikidata precedence was lost';
  END IF;
END
$$;

-- The Sports.ru squad source currently repeats the same 176 club slugs across
-- thousands of player rows. Verify that MATERIALIZED unique-slug resolution
-- calls the resolver once per distinct slug, not once per player.
CREATE TEMP SEQUENCE resolver_calls;
CREATE OR REPLACE FUNCTION pg_temp.count_slug_resolution(p_slug text)
RETURNS text
LANGUAGE plpgsql
VOLATILE
AS $$
BEGIN
  PERFORM nextval('pg_temp.resolver_calls');
  RETURN p_slug;
END;
$$;

CREATE TEMP TABLE sports_ru_candidates_test (
  player_id integer PRIMARY KEY,
  club_slug text
);

INSERT INTO sports_ru_candidates_test
SELECT n,
       CASE
         WHEN n % 10 = 0 THEN NULL
         WHEN n % 3 = 0 THEN 'club-a'
         ELSE 'club-b'
       END
  FROM generate_series(1, 100) AS n;

DO $$
DECLARE
  v_resolved_rows integer;
  v_calls bigint;
BEGIN
  WITH slug_keys AS MATERIALIZED (
    SELECT candidates.club_slug,
           pg_temp.count_slug_resolution(candidates.club_slug) AS club_key
      FROM (
        SELECT DISTINCT club_slug
          FROM sports_ru_candidates_test
         WHERE club_slug IS NOT NULL
      ) candidates
  ),
  mapped AS (
    SELECT p.player_id, k.club_key
      FROM sports_ru_candidates_test p
      JOIN slug_keys k ON k.club_slug = p.club_slug
  )
  SELECT count(*) INTO v_resolved_rows FROM mapped;

  SELECT last_value INTO v_calls FROM pg_temp.resolver_calls;
  IF v_calls <> 2 THEN
    RAISE EXCEPTION 'expected resolver to run once for each of 2 unique slugs; calls=%', v_calls;
  END IF;
  IF v_resolved_rows <> 90 THEN
    RAISE EXCEPTION 'slug mapping lost or duplicated player rows; expected 90, got %', v_resolved_rows;
  END IF;
END
$$;

ROLLBACK;
