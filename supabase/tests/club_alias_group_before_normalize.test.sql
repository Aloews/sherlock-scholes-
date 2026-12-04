-- The optimized same_match builder groups raw source names before applying
-- the deterministic normalizer. This must be exactly equivalent to normalizing
-- each player-level row first, grouping, and then applying the seen >= 2 rule.
BEGIN;

CREATE TEMP TABLE same_match_alias_fixture (
  scope text,
  ru text,
  en text
);

INSERT INTO same_match_alias_fixture(scope,ru,en) VALUES
  ('Россия','Спартак','Spartak Moscow'),
  ('Россия','Спартак','Spartak Moscow'),
  ('Россия','Спартак','Spartak Moscow'),
  ('Россия','СПАРТАК ','Spartak Moscow'),
  ('Россия','СПАРТАК ','SPARTAK MOSCOW'),
  ('Англия','Спартак','Spartak Moscow'),
  ('Англия','Арсенал','Arsenal'),
  ('Англия','Арсенал','Arsenal'),
  ('Россия','Ливерпуль','Liverpool'),
  ('Россия','Ливерпуль','Liverpool'),
  ('Россия','Ливерпуль','Liverpool'),
  ('Россия','Liverpool','Liverpool'),
  ('Россия','Челси','Челси'),
  ('Россия','','Chelsea'),
  ('Россия',NULL,'Chelsea');

CREATE FUNCTION pg_temp.test_club_norm(p_name text)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT nullif(
    btrim(regexp_replace(lower(coalesce(p_name,'')), '\\s+', ' ', 'g')),
    ''
  );
$$;

DO $$
DECLARE
  v_old_count integer;
  v_new_count integer;
BEGIN
  WITH old_result AS MATERIALIZED (
    SELECT pg_temp.test_club_norm(ru) AS k,
           coalesce(scope,'') AS scope,
           pg_temp.test_club_norm(en) AS ck,
           count(*)::bigint AS seen
      FROM same_match_alias_fixture
     WHERE ru ~ '[А-Яа-яЁё]'
       AND en !~ '[А-Яа-яЁё]'
     GROUP BY 1,2,3
  ),
  old_final AS (
    SELECT k,scope,ck,seen
      FROM old_result
     WHERE k IS NOT NULL AND ck IS NOT NULL AND k<>ck AND seen>=2
  ),
  raw_counts AS MATERIALIZED (
    SELECT coalesce(scope,'') AS scope,ru,en,count(*)::bigint AS seen
      FROM same_match_alias_fixture
     WHERE ru ~ '[А-Яа-яЁё]'
       AND en !~ '[А-Яа-яЁё]'
     GROUP BY coalesce(scope,''),ru,en
  ),
  new_result AS (
    SELECT pg_temp.test_club_norm(ru) AS k,
           scope,
           pg_temp.test_club_norm(en) AS ck,
           sum(seen)::bigint AS seen
      FROM raw_counts
     GROUP BY 1,2,3
  ),
  new_final AS (
    SELECT k,scope,ck,seen
      FROM new_result
     WHERE k IS NOT NULL AND ck IS NOT NULL AND k<>ck AND seen>=2
  ),
  old_only AS (
    SELECT * FROM old_final
    EXCEPT ALL
    SELECT * FROM new_final
  ),
  new_only AS (
    SELECT * FROM new_final
    EXCEPT ALL
    SELECT * FROM old_final
  )
  SELECT (SELECT count(*) FROM old_final),
         (SELECT count(*) FROM new_final)
    INTO v_old_count,v_new_count;

  IF v_old_count <> 3 OR v_new_count <> 3 THEN
    RAISE EXCEPTION 'expected three scoped aliases, old=% new=%',v_old_count,v_new_count;
  END IF;

  IF EXISTS (
    WITH old_final AS (
      SELECT pg_temp.test_club_norm(ru) AS k,coalesce(scope,'') AS scope,
             pg_temp.test_club_norm(en) AS ck,count(*)::bigint AS seen
        FROM same_match_alias_fixture
       WHERE ru ~ '[А-Яа-яЁё]' AND en !~ '[А-Яа-яЁё]'
       GROUP BY 1,2,3
      HAVING count(*)>=2
    ),
    raw_counts AS MATERIALIZED (
      SELECT coalesce(scope,'') AS scope,ru,en,count(*)::bigint AS seen
        FROM same_match_alias_fixture
       WHERE ru ~ '[А-Яа-яЁё]' AND en !~ '[А-Яа-яЁё]'
       GROUP BY coalesce(scope,''),ru,en
    ),
    new_final AS (
      SELECT pg_temp.test_club_norm(ru) AS k,scope,
             pg_temp.test_club_norm(en) AS ck,sum(seen)::bigint AS seen
        FROM raw_counts
       GROUP BY 1,2,3
      HAVING sum(seen)>=2
    )
    SELECT 1 FROM (
      (SELECT * FROM old_final WHERE k IS NOT NULL AND ck IS NOT NULL AND k<>ck
       EXCEPT ALL
       SELECT * FROM new_final WHERE k IS NOT NULL AND ck IS NOT NULL AND k<>ck)
      UNION ALL
      (SELECT * FROM new_final WHERE k IS NOT NULL AND ck IS NOT NULL AND k<>ck
       EXCEPT ALL
       SELECT * FROM old_final WHERE k IS NOT NULL AND ck IS NOT NULL AND k<>ck)
    ) diff
  ) THEN
    RAISE EXCEPTION 'group-before-normalize changed same_match alias semantics';
  END IF;
END
$$;

ROLLBACK;
