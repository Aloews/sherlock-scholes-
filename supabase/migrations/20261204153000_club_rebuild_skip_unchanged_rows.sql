-- Avoid rewriting club cache rows when the source facts have not changed.
-- These two daily rebuilds previously refreshed fetched_at on every conflict,
-- producing millions of no-op heap updates and unnecessary WAL/vacuum work.
-- fetched_at now means "last content refresh"; it advances when persisted facts
-- change. No cache rows are deleted and the rebuild inputs/order remain intact.

CREATE OR REPLACE FUNCTION public.rebuild_club_matches()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
SET statement_timeout = '30s'
SET work_mem = '64MB'
AS $function$
DECLARE
  v_count integer;
BEGIN
  INSERT INTO club_match (match_date, home_key, away_key, tournament,
                          home_team, away_team, home_score, away_score, fetched_at)
  SELECT DISTINCT ON (m.match_date, m.home_key, m.away_key)
         m.match_date, m.home_key, m.away_key, m.tournament,
         m.home_team, m.away_team, m.home_score, m.away_score, now()
    FROM (
      SELECT d.match_date, d.tournament, d.home_team, d.away_team,
             d.home_score, d.away_score,
             sh.club_key AS home_key, sa.club_key AS away_key
        FROM (
          SELECT DISTINCT ON (s.match_date, s.tournament, s.home_team, s.away_team)
                 s.match_date, s.tournament, s.home_team, s.away_team,
                 s.home_score, s.away_score
            FROM player_match_stats s
           WHERE NOT s.disputed
             AND s.home_score IS NOT NULL
             AND s.away_score IS NOT NULL
             AND s.match_date >= current_date - 365
           ORDER BY s.match_date, s.tournament, s.home_team, s.away_team,
                    s.fetched_at DESC NULLS LAST,
                    s.home_score DESC NULLS LAST,
                    s.away_score DESC NULLS LAST
        ) d
        JOIN club_name_seen sh
          ON sh.team = d.home_team AND sh.scope = coalesce(tournament_scope(d.tournament), '')
        JOIN club_name_seen sa
          ON sa.team = d.away_team AND sa.scope = coalesce(tournament_scope(d.tournament), '')
       WHERE sh.club_key IS NOT NULL AND sa.club_key IS NOT NULL
    ) m
   WHERE m.home_key IS NOT NULL AND m.away_key IS NOT NULL
     AND m.home_key <> m.away_key
     AND (
       tournament_scope(m.tournament) IS DISTINCT FROM 'Россия'
       OR (
         EXISTS (SELECT 1 FROM football_club f
                  WHERE f.club_key = m.home_key AND f.country = 'Россия')
         AND
         EXISTS (SELECT 1 FROM football_club f
                  WHERE f.club_key = m.away_key AND f.country = 'Россия')
       )
     )
   ORDER BY m.match_date, m.home_key, m.away_key, m.home_score DESC NULLS LAST
  ON CONFLICT (match_date, home_key, away_key) DO UPDATE SET
    tournament = EXCLUDED.tournament,
    home_team  = EXCLUDED.home_team,
    away_team  = EXCLUDED.away_team,
    home_score = EXCLUDED.home_score,
    away_score = EXCLUDED.away_score,
    fetched_at = now()
  WHERE (club_match.tournament, club_match.home_team, club_match.away_team,
         club_match.home_score, club_match.away_score)
    IS DISTINCT FROM
        (EXCLUDED.tournament, EXCLUDED.home_team, EXCLUDED.away_team,
         EXCLUDED.home_score, EXCLUDED.away_score);

  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$function$;

CREATE OR REPLACE FUNCTION public.rebuild_club_squads()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $function$
DECLARE
  v_count integer;
BEGIN
  CREATE TEMPORARY TABLE _pm ON COMMIT DROP AS
    SELECT d.card_id, d.match_date, d.tournament,
           is_national_tournament(d.tournament) AS is_nat,
           sh.club_key AS home_key, sa.club_key AS away_key
      FROM player_match_days d
      LEFT JOIN club_name_seen sh
        ON sh.team = d.home_team AND sh.scope = coalesce(tournament_scope(d.tournament), '')
      LEFT JOIN club_name_seen sa
        ON sa.team = d.away_team AND sa.scope = coalesce(tournament_scope(d.tournament), '');
  CREATE INDEX ON _pm (card_id);

  CREATE TEMPORARY TABLE _squad_evidence ON COMMIT DROP AS
  WITH from_wikidata AS (
    SELECT q.card_id, q.club_key,
           CASE WHEN EXISTS (
                  SELECT 1 FROM _pm p
                   WHERE p.card_id = q.card_id
                     AND NOT p.is_nat
                     AND p.match_date > q.joined_at
                     AND coalesce(p.home_key, '') <> q.club_key
                     AND coalesce(p.away_key, '') <> q.club_key)
                THEN 4 ELSE 0 END AS trust,
           'wikidata' AS source
      FROM club_squad q
      JOIN cards c ON c.id = q.card_id AND c.active AND c.category = 'player'
     WHERE q.left_at IS NULL AND q.source = 'wikidata'
  ),
  wiki AS (
    SELECT cc.card_id, cc.club_key, 1 AS trust, 'wiki_career' AS source
      FROM card_current_club cc
      JOIN cards c ON c.id = cc.card_id AND c.active AND c.category = 'player'
     WHERE cc.club_key IS NOT NULL
  ),
  from_matches AS (
    SELECT DISTINCT ON (x.card_id) x.card_id, x.club_key, 2, 'matches'
      FROM (
        SELECT p.card_id, t.club_key, count(*) AS n
          FROM _pm p
          CROSS JOIN LATERAL (VALUES (p.home_key), (p.away_key)) AS t(club_key)
          JOIN cards c ON c.id = p.card_id AND c.active AND c.category = 'player'
         WHERE p.match_date >= current_date - 400
           AND NOT p.is_nat
           AND t.club_key IS NOT NULL
         GROUP BY p.card_id, t.club_key
        HAVING count(*) >= 2
      ) x
     ORDER BY x.card_id, x.n DESC, x.club_key
  ),
  -- Resolve each distinct Sports.ru club slug once, not once per player.
  -- Production currently has 1,826 non-null player rows but only 176 slugs.
  sports_ru_club_keys AS MATERIALIZED (
    SELECT candidates.club_slug,
           resolve_club_key(candidates.club_slug, NULL) AS club_key
      FROM (
        SELECT DISTINCT s.club_slug
          FROM sports_ru_player s
          JOIN cards c ON c.id = s.card_id AND c.active AND c.category = 'player'
         WHERE s.club_slug IS NOT NULL
      ) candidates
  ),
  from_sports_ru AS (
    SELECT s.card_id, k.club_key, 3, 'sports_ru'
      FROM sports_ru_player s
      JOIN cards c ON c.id = s.card_id AND c.active AND c.category = 'player'
      JOIN sports_ru_club_keys k ON k.club_slug = s.club_slug
  )
  SELECT * FROM from_wikidata
  UNION ALL SELECT * FROM wiki
  UNION ALL SELECT * FROM from_matches
  UNION ALL SELECT * FROM from_sports_ru;

  CREATE TEMPORARY TABLE _squad_now ON COMMIT DROP AS
  SELECT DISTINCT ON (e.card_id) e.card_id, e.club_key, e.source
    FROM _squad_evidence e
    JOIN football_club f ON f.club_key = e.club_key AND f.kind = 'club'
   WHERE e.club_key IS NOT NULL
   ORDER BY e.card_id, e.trust;
  CREATE INDEX ON _squad_now (card_id);

  CREATE TEMPORARY TABLE _squad_dates ON COMMIT DROP AS
  SELECT n.card_id, n.club_key, min(p.match_date) AS first_match
    FROM _squad_now n
    JOIN _pm p ON p.card_id = n.card_id
   WHERE p.home_key = n.club_key OR p.away_key = n.club_key
   GROUP BY n.card_id, n.club_key;

  UPDATE club_squad q
     SET left_at = coalesce(
           (SELECT max(d.match_date) FROM player_match_days d WHERE d.card_id = q.card_id),
           current_date)
   WHERE q.left_at IS NULL
     AND NOT EXISTS (
       SELECT 1 FROM _squad_now n
        WHERE n.card_id = q.card_id AND n.club_key = q.club_key);

  INSERT INTO club_squad (club_key, card_id, joined_at, left_at, source, fetched_at)
  SELECT n.club_key, n.card_id, d.first_match, NULL, n.source, now()
    FROM _squad_now n
    LEFT JOIN _squad_dates d ON d.card_id = n.card_id AND d.club_key = n.club_key
  ON CONFLICT (club_key, card_id) DO UPDATE SET
    left_at    = NULL,
    joined_at  = coalesce(club_squad.joined_at, EXCLUDED.joined_at),
    source     = CASE WHEN club_squad.source = 'wikidata' THEN 'wikidata'
                      ELSE EXCLUDED.source END,
    fetched_at = now()
  WHERE (club_squad.left_at, club_squad.joined_at, club_squad.source)
    IS DISTINCT FROM
        (NULL::date,
         coalesce(club_squad.joined_at, EXCLUDED.joined_at),
         CASE WHEN club_squad.source = 'wikidata' THEN 'wikidata'
              ELSE EXCLUDED.source END);

  SELECT count(*) INTO v_count FROM club_squad WHERE left_at IS NULL;
  RETURN v_count;
END;
$function$;
