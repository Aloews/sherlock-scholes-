-- Track collection completeness separately from fame. Fame is derived only
-- from verified page-view evidence; missing evidence is NOT Common.
ALTER TABLE public.cards
  ADD COLUMN IF NOT EXISTS pageviews_checked_at timestamptz,
  ADD COLUMN IF NOT EXISTS pageviews_world_checked_at timestamptz,
  ADD COLUMN IF NOT EXISTS pageviews_status text NOT NULL DEFAULT 'pending';

ALTER TABLE public.cards
  DROP CONSTRAINT IF EXISTS cards_pageviews_status_check;
ALTER TABLE public.cards
  ADD CONSTRAINT cards_pageviews_status_check
  CHECK (pageviews_status IN ('pending', 'partial', 'scoped', 'unresolved', 'complete', 'no_data'));

COMMENT ON COLUMN public.cards.pageviews_checked_at IS
  'Last Wikimedia collection attempt (including home-language and partial retries) for the current card identity.';
COMMENT ON COLUMN public.cards.pageviews_world_checked_at IS
  'Last fully completed all-language Wikimedia snapshot; only this timestamp controls the 180-day global Fame refresh.';
COMMENT ON COLUMN public.cards.pageviews_status IS
  'Collection state: scoped includes legacy or home-only evidence awaiting a complete world pass; pending/partial/unresolved are not eligible for Common; complete/no_data mean the all-language pass finished.';

-- Match the actual PostgREST queue predicates and sort orders. The old
-- Fame-first index made status-specific backfill queries sort/scan unrelated
-- rows, which becomes wasteful once the queue is drained at scale.
DROP INDEX IF EXISTS public.cards_pageviews_queue_idx;
CREATE INDEX IF NOT EXISTS cards_pageviews_queue_attempt_idx
  ON public.cards (
    pageviews_status,
    pageviews_checked_at ASC NULLS FIRST,
    fame ASC NULLS FIRST,
    id
  )
  WHERE active AND category IN ('player','woman');

CREATE INDEX IF NOT EXISTS cards_pageviews_queue_world_idx
  ON public.cards (
    pageviews_status,
    pageviews_world_checked_at ASC NULLS FIRST,
    pageviews_checked_at ASC NULLS FIRST,
    id
  )
  WHERE active AND category IN ('player','woman');

-- Existing non-null Fame came from the legacy pageview pipeline. Preserve it as
-- usable historical evidence, but do not claim that a complete world snapshot
-- exists: it must enter the all-language backfill immediately. Null-Fame rows
-- remain pending and are serviced first so they can be ranked as soon as possible.
UPDATE public.cards
   SET pageviews_status='scoped'
 WHERE category IN ('player','woman')
   AND fame IS NOT NULL
   AND pageviews_status='pending';

-- Identity changes invalidate page-view evidence. Country changes only require
-- a fresh home-language pass; name/QID/category changes invalidate all evidence.
CREATE OR REPLACE FUNCTION public.invalidate_card_pageviews_on_identity_change()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF NEW.name IS DISTINCT FROM OLD.name
     OR NEW.wikidata_qid IS DISTINCT FROM OLD.wikidata_qid
     OR NEW.category IS DISTINCT FROM OLD.category THEN
    NEW.pageviews := NULL;
    NEW.pageviews_i18n := NULL;
    NEW.pageviews_checked_at := NULL;
    NEW.pageviews_world_checked_at := NULL;
    NEW.pageviews_status := 'pending';
    NEW.fame := NULL;
    NEW.fame_home := NULL;
    NEW.fame_world := NULL;
  ELSIF NEW.country IS DISTINCT FROM OLD.country THEN
    -- The world-language snapshot is still valid; only the home-language
    -- percentile needs recalculation for the new country.
    NEW.pageviews_checked_at := NULL;
    NEW.fame_home := NULL;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS cards_invalidate_pageviews_on_identity_change ON public.cards;
CREATE TRIGGER cards_invalidate_pageviews_on_identity_change
BEFORE UPDATE OF name, wikidata_qid, category, country ON public.cards
FOR EACH ROW EXECUTE FUNCTION public.invalidate_card_pageviews_on_identity_change();


-- A QID that fails P31=Q5 is not safe to keep. Compare-and-set by both card
-- and old QID so a concurrent correct resolver cannot be overwritten.
CREATE OR REPLACE FUNCTION public.clear_invalid_card_wikidata_ids(p_rows jsonb)
RETURNS integer
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $clear_invalid$
DECLARE
  v_cleared integer;
BEGIN
  WITH src AS (
    SELECT (r->>'card_id')::uuid AS card_id, r->>'qid' AS qid
    FROM jsonb_array_elements(COALESCE(p_rows,'[]'::jsonb)) r
    WHERE r ? 'card_id' AND r ? 'qid'
  ), changed AS (
    UPDATE public.cards c
       SET wikidata_qid=NULL
      FROM src s
     WHERE c.id=s.card_id AND c.wikidata_qid=s.qid
    RETURNING c.id
  )
  SELECT count(*)::integer INTO v_cleared FROM changed;
  RETURN COALESCE(v_cleared,0);
END;
$clear_invalid$;

REVOKE ALL ON FUNCTION public.clear_invalid_card_wikidata_ids(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.clear_invalid_card_wikidata_ids(jsonb) TO service_role;

-- One merge endpoint supports both collection modes:
--   partial  = merge a home-language subset without destroying other languages;
--   complete = replace with the fully refreshed set of current Wikidata sitelinks;
--   unresolved = clear data tied to an identity that failed the P31=Q5 guard.
CREATE OR REPLACE FUNCTION public.merge_card_pageviews(p_rows jsonb)
RETURNS TABLE(written integer, seen integer)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_written integer;
  v_seen integer;
BEGIN
  WITH src AS (
    SELECT
      (r->>'card_id')::uuid AS card_id,
      CASE WHEN jsonb_typeof(r->'views') = 'object'
           THEN r->'views' ELSE '{}'::jsonb END AS views,
      COALESCE(NULLIF(r->>'status',''), 'partial') AS status,
      COALESCE((r->>'replace')::boolean, false) AS replace_views,
      COALESCE((r->>'reset')::boolean, false) AS reset_views,
      COALESCE((r->>'world_complete')::boolean, false) AS world_complete,
      (r ? 'expected_qid') AS has_expected_qid,
      r->>'expected_qid' AS expected_qid,
      CASE WHEN jsonb_typeof(r->'remove_languages') = 'array'
           THEN ARRAY(SELECT jsonb_array_elements_text(r->'remove_languages'))
           ELSE ARRAY[]::text[] END AS remove_languages
    FROM jsonb_array_elements(COALESCE(p_rows, '[]'::jsonb)) r
    WHERE (r->>'card_id') IS NOT NULL
  ),
  upd AS (
    UPDATE public.cards c
       SET pageviews_i18n = CASE
             WHEN s.replace_views OR s.reset_views THEN s.views
             ELSE (COALESCE(c.pageviews_i18n, '{}'::jsonb) - s.remove_languages) || s.views
           END,
           pageviews_checked_at = now(),
           pageviews_world_checked_at = CASE WHEN s.world_complete THEN now()
                                              ELSE c.pageviews_world_checked_at END,
           pageviews_status = s.status,
           fame = CASE WHEN s.reset_views THEN NULL ELSE c.fame END,
           fame_home = CASE WHEN s.reset_views THEN NULL ELSE c.fame_home END,
           fame_world = CASE WHEN s.reset_views THEN NULL ELSE c.fame_world END,
           pageviews = CASE
             WHEN s.status = 'unresolved' OR s.reset_views THEN NULL
             WHEN s.status IN ('complete', 'no_data') THEN
               CASE WHEN s.views ? 'ru'
                    THEN NULLIF(s.views->>'ru','')::bigint
                    ELSE 0::bigint END
             WHEN s.views ? 'ru' THEN NULLIF(s.views->>'ru','')::bigint
             ELSE c.pageviews
           END
      FROM src s
     WHERE c.id = s.card_id
       AND (
         NOT s.has_expected_qid
         OR c.wikidata_qid IS NOT DISTINCT FROM s.expected_qid
       )
    RETURNING c.id
  )
  SELECT (SELECT count(*)::integer FROM upd),
         (SELECT count(*)::integer FROM src)
    INTO v_written, v_seen;

  RETURN QUERY SELECT COALESCE(v_written,0), COALESCE(v_seen,0);
END;
$$;

REVOKE ALL ON FUNCTION public.merge_card_pageviews(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.merge_card_pageviews(jsonb) TO service_role;

CREATE OR REPLACE FUNCTION public.card_has_verified_honours(p_facts jsonb)
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
SET search_path = pg_catalog, public
AS $honours$
BEGIN
  IF jsonb_typeof(p_facts->'honours') IS DISTINCT FROM 'array' THEN
    RETURN false;
  END IF;

  RETURN EXISTS (
    SELECT 1
    FROM jsonb_array_elements(p_facts->'honours') AS item(value)
    CROSS JOIN LATERAL (
      SELECT COALESCE(item.value->>'count','') AS count_text
    ) cv
    WHERE jsonb_typeof(item.value) = 'object'
      AND length(trim(COALESCE(item.value->>'title',''))) >= 3
      AND lower(trim(COALESCE(item.value->>'role','player'))) IN ('player','')
      AND lower(trim(COALESCE(item.value->>'kind',''))) IN ('team','personal')
      AND CASE
            WHEN cv.count_text = '' THEN true
            WHEN cv.count_text ~ '^[0-9]{1,9}$' THEN cv.count_text::integer >= 1
            ELSE false
          END
      AND COALESCE(item.value->>'title','') !~* '\{\{|\}\}|\|url\s*=|https?://'
      AND COALESCE(item.value->>'title','') !~* 'финалист|полуфиналист|вице-чемпион|серебряный приз[её]р|бронзовый приз[её]р|второе место|третье место|третий игрок|silver medalist|silver medallist|bronze medalist|bronze medallist|third.?place|third.?placed|semi.?finalist|участник|номинант|runner.?up|finalist|participant|nominee'
      AND lower(trim(both ' «»„“.,:;!?' from COALESCE(item.value->>'title','')))
          NOT IN ('награда','награды','награда «»','итого','всего за карьеру','career total','career totals','total')
  );
EXCEPTION
  WHEN invalid_text_representation OR numeric_value_out_of_range THEN
    RETURN false;
END;
$honours$;
CREATE OR REPLACE FUNCTION public.card_has_verified_honours_for_category(
  p_facts jsonb,
  p_category text
)
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
SET search_path = pg_catalog, public
AS $category_honours$
DECLARE
  v_category text := lower(COALESCE(p_category,''));
  v_source text := NULLIF(trim(p_facts->>'honours_source'),'');
  v_synced_raw text := NULLIF(trim(p_facts->>'honours_synced_at'),'');
  v_synced_at timestamptz;
BEGIN
  IF jsonb_typeof(p_facts->'honours') IS DISTINCT FROM 'array' THEN
    RETURN false;
  END IF;

  -- Structured awards need the source URL and a successful sync timestamp.
  -- This prevents manually pasted/partial facts from promoting a card.
  IF v_source IS NULL OR v_source !~* '^https?://\S+
  EXCEPTION
    WHEN invalid_text_representation OR datetime_field_overflow THEN
      RETURN false;
  END;
  IF v_synced_at IS NULL THEN
    RETURN false;
  END IF;

  IF v_category NOT IN ('player','woman','coach','club') THEN
    RETURN false;
  END IF;

  RETURN EXISTS (
    SELECT 1
    FROM jsonb_array_elements(p_facts->'honours') AS item(value)
    CROSS JOIN LATERAL (
      SELECT COALESCE(item.value->>'count','') AS count_text,
             lower(trim(COALESCE(item.value->>'role',''))) AS honour_role
    ) cv
    WHERE jsonb_typeof(item.value) = 'object'
      AND length(trim(COALESCE(item.value->>'title',''))) >= 3
      AND (
        (v_category IN ('player','woman') AND cv.honour_role IN ('','player'))
        OR (v_category='coach' AND cv.honour_role='manager')
        OR (v_category='club' AND cv.honour_role IN ('','club','team'))
      )
      AND lower(trim(COALESCE(item.value->>'kind',''))) IN ('team','personal')
      AND CASE
            WHEN cv.count_text = '' THEN true
            WHEN cv.count_text ~ '^[0-9]{1,9}$' THEN cv.count_text::integer >= 1
            ELSE false
          END
      AND COALESCE(item.value->>'title','') !~* '\{\{|\}\}|\|url\s*=|https?://'
      AND COALESCE(item.value->>'title','') !~* 'финалист|полуфиналист|вице-чемпион|серебряный приз[её]р|бронзовый приз[её]р|второе место|третье место|третий игрок|silver medalist|silver medallist|bronze medalist|bronze medallist|third.?place|third.?placed|semi.?finalist|участник|номинант|runner.?up|finalist|participant|nominee'
      AND lower(trim(both ' «»„“.,:;!?' from COALESCE(item.value->>'title','')))
          NOT IN ('награда','награды','награда «»','итого','всего за карьеру','career total','career totals','total')
  );
EXCEPTION
  WHEN invalid_text_representation OR numeric_value_out_of_range OR datetime_field_overflow THEN
    RETURN false;
END;
$category_honours$;

CREATE OR REPLACE FUNCTION public.card_tier_for_signals(
  p_category text,
  p_fame smallint,
  p_market_value_eur bigint,
  p_market_value_at date,
  p_born_on date,
  p_facts jsonb,
  p_pageviews_status text,
  p_existing_tier text
)
RETURNS text
LANGUAGE plpgsql
STABLE
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_base text;
  v_value_tier text := 'common';
  v_age integer;
  v_has_honours boolean := public.card_has_verified_honours_for_category(p_facts,p_category);
BEGIN
  IF p_existing_tier = 'icon' THEN
    RETURN 'icon';
  END IF;

  v_base := CASE
    WHEN p_fame >= 99 AND v_has_honours THEN 'legendary'
    WHEN p_fame >= 95 THEN 'epic'
    WHEN p_fame >= 75 THEN 'rare'
    WHEN p_category IN ('player','woman')
      AND p_fame IS NULL
      AND COALESCE(p_pageviews_status, 'pending') IN ('pending','partial','scoped','unresolved','complete')
      THEN 'unranked'
    ELSE 'common'
  END;

  IF p_category NOT IN ('player', 'woman')
     OR p_market_value_eur IS NULL
     OR p_market_value_at IS NULL
     OR p_market_value_at > current_date
     OR p_market_value_at < current_date - 548 THEN
    RETURN v_base;
  END IF;

  IF p_born_on IS NOT NULL THEN
    v_age := extract(year from age(current_date, p_born_on))::integer;
  END IF;

  IF p_market_value_eur >= 100000000 THEN
    v_value_tier := 'epic';
  ELSIF v_age BETWEEN 16 AND 20 AND p_market_value_eur >= 20000000 THEN
    v_value_tier := 'prospect';
  ELSIF v_age BETWEEN 21 AND 23 AND p_market_value_eur >= 40000000 THEN
    v_value_tier := 'prospect';
  ELSIF p_market_value_eur >= 50000000 THEN
    v_value_tier := 'rare';
  END IF;

  IF v_base = 'legendary' THEN
    RETURN 'legendary';
  ELSIF v_base = 'epic' OR v_value_tier = 'epic' THEN
    RETURN 'epic';
  ELSIF v_value_tier = 'prospect' THEN
    RETURN 'prospect';
  ELSIF v_base = 'rare' OR v_value_tier = 'rare' THEN
    RETURN 'rare';
  ELSIF v_base = 'unranked' THEN
    RETURN 'unranked';
  END IF;

  RETURN 'common';
END;
$$;

CREATE OR REPLACE FUNCTION public.sync_card_tier_from_signals()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  NEW.tier := public.card_tier_for_signals(
    NEW.category,
    NEW.fame,
    NEW.market_value_eur,
    NEW.market_value_at,
    NEW.born_on,
    NEW.facts,
    NEW.pageviews_status,
    NEW.tier
  );
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS cards_sync_tier_on_insert ON public.cards;
DROP TRIGGER IF EXISTS cards_sync_tier_on_update ON public.cards;

CREATE TRIGGER cards_sync_tier_on_insert
BEFORE INSERT ON public.cards
FOR EACH ROW EXECUTE FUNCTION public.sync_card_tier_from_signals();

CREATE TRIGGER cards_sync_tier_on_update
BEFORE UPDATE OF tier, fame, market_value_eur, market_value_at, born_on,
                 category, facts, pageviews_status, name, wikidata_qid, country
ON public.cards
FOR EACH ROW EXECUTE FUNCTION public.sync_card_tier_from_signals();

-- Remove the legacy signature so no caller can silently use a rule without
-- collection status.
DROP FUNCTION IF EXISTS public.card_tier_for_signals(text, smallint, bigint, date, date, jsonb, text);

UPDATE public.cards c
   SET tier = public.card_tier_for_signals(
     c.category, c.fame, c.market_value_eur, c.market_value_at, c.born_on,
     c.facts, c.pageviews_status, c.tier
   )
 WHERE c.tier IS DISTINCT FROM public.card_tier_for_signals(
     c.category, c.fame, c.market_value_eur, c.market_value_at, c.born_on,
     c.facts, c.pageviews_status, c.tier
   );

COMMENT ON FUNCTION public.card_tier_for_signals(text, smallint, bigint, date, date, jsonb, text, text)
  IS 'Popularity and market-value tier; active player with null Fame and incomplete Wikimedia pageview collection is unranked, not Common.';


-- Fame/global and Fame/world are ranked only after the all-language pass.
-- A home-only scoped pass may populate fame_home, but it cannot compete in the
-- global percentile against cards that have a complete world-language census.
CREATE OR REPLACE FUNCTION public.refresh_card_fame()
RETURNS TABLE(family text, n_cards bigint, no_data bigint, no_home bigint, no_world bigint)
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $refresh_fame$
DECLARE
  min_cohort constant integer := 10;
BEGIN
  WITH metric AS (
    SELECT
      c.id,
      CASE WHEN c.category = 'player' THEN 'player' WHEN c.category = 'woman' THEN 'woman' ELSE 'other' END AS fam,
      CASE WHEN c.category NOT IN ('player','woman') OR c.pageviews_status IN ('complete','no_data')
           THEN GREATEST(COALESCE(c.pageviews,0),COALESCE(pv.mx,0))
           ELSE 0 END AS v_max,
      CASE WHEN c.category NOT IN ('player','woman') OR c.pageviews_status IN ('complete','no_data')
           THEN GREATEST(COALESCE(c.pageviews,0),COALESCE(pv.total,0))
           ELSE 0 END AS v_world,
      hm.lang AS home_lang,
      COALESCE(hm.mx,0) AS v_home
    FROM public.cards c
    LEFT JOIN LATERAL (
      SELECT max(e.v::bigint) AS mx, sum(e.v::bigint) AS total
      FROM jsonb_each_text(COALESCE(c.pageviews_i18n,'{}'::jsonb)) AS e(k,v)
    ) pv ON true
    LEFT JOIN LATERAL (
      SELECT s.lang, max(s.views) AS mx
      FROM (
        SELECT w.lang, e.v::bigint AS views
        FROM jsonb_each_text(COALESCE(c.pageviews_i18n,'{}'::jsonb)) AS e(k,v)
        JOIN public.country_wiki_lang w
          ON w.lang=e.k AND w.country_code=c.country
        UNION ALL
        SELECT 'ru', COALESCE(c.pageviews,0)
        WHERE COALESCE(c.pageviews,0)>0
          AND EXISTS (
            SELECT 1 FROM public.country_wiki_lang w
            WHERE w.country_code=c.country AND w.lang='ru'
          )
      ) s
      WHERE c.category NOT IN ('player','woman')
         OR c.pageviews_status IN ('scoped','complete','no_data')
      GROUP BY s.lang
      ORDER BY 2 DESC
      LIMIT 1
    ) hm ON true
    WHERE c.active
  ), cohort AS (
    SELECT fam, home_lang, count(*) AS n
    FROM metric
    WHERE v_home>0
    GROUP BY fam, home_lang
  ), ranked AS (
    SELECT m.id,
      CASE WHEN m.v_max=0 THEN NULL ELSE
        round(100*percent_rank() OVER (
          PARTITION BY m.fam,(m.v_max>0) ORDER BY m.v_max
        ))::smallint END AS fame,
      CASE WHEN m.v_world=0 THEN NULL ELSE
        round(100*percent_rank() OVER (
          PARTITION BY m.fam,(m.v_world>0) ORDER BY m.v_world
        ))::smallint END AS fame_world,
      CASE WHEN m.v_home=0 OR co.n IS NULL OR co.n<min_cohort THEN NULL ELSE
        round(100*percent_rank() OVER (
          PARTITION BY m.fam,m.home_lang,(m.v_home>0) ORDER BY m.v_home
        ))::smallint END AS fame_home
    FROM metric m
    LEFT JOIN cohort co ON co.fam=m.fam AND co.home_lang=m.home_lang
  )
  UPDATE public.cards c
     SET fame=CASE
           WHEN c.category NOT IN ('player','woman')
             OR c.pageviews_status IN ('complete','no_data') THEN r.fame
           ELSE c.fame
         END,
         fame_world=CASE
           WHEN c.category NOT IN ('player','woman')
             OR c.pageviews_status IN ('complete','no_data') THEN r.fame_world
           ELSE c.fame_world
         END,
         fame_home=CASE
           WHEN c.category NOT IN ('player','woman')
             OR c.pageviews_status IN ('scoped','complete','no_data') THEN r.fame_home
           ELSE c.fame_home
         END
    FROM ranked r
   WHERE r.id=c.id
     AND (
       (
         (c.category NOT IN ('player','woman') OR c.pageviews_status IN ('complete','no_data'))
         AND (c.fame IS DISTINCT FROM r.fame OR c.fame_world IS DISTINCT FROM r.fame_world)
       )
       OR (
         (c.category NOT IN ('player','woman') OR c.pageviews_status IN ('scoped','complete','no_data'))
         AND c.fame_home IS DISTINCT FROM r.fame_home
       )
     );

  UPDATE public.cards
     SET fame=NULL, fame_world=NULL, fame_home=NULL
   WHERE NOT active
     AND (fame IS NOT NULL OR fame_world IS NOT NULL OR fame_home IS NOT NULL);

  UPDATE public.cards c
     SET tier=public.card_tier_for_signals(
       c.category,c.fame,c.market_value_eur,c.market_value_at,c.born_on,
       c.facts,c.pageviews_status,c.tier
     )
   WHERE c.tier IS DISTINCT FROM public.card_tier_for_signals(
       c.category,c.fame,c.market_value_eur,c.market_value_at,c.born_on,
       c.facts,c.pageviews_status,c.tier
     );

  UPDATE public.cards
     SET tags=(SELECT array_agg(t) FROM unnest(tags) t WHERE t<>'star')
   WHERE tags && ARRAY['star'];

  UPDATE public.cards
     SET tags=(SELECT array_agg(t) FROM unnest(tags) t WHERE t<>'legend')
   WHERE tags && ARRAY['legend']
     AND (fame IS NULL OR fame<99 OR category NOT IN ('player','woman')
          OR NOT public.card_has_verified_honours_for_category(facts,category));

  UPDATE public.cards
     SET tags=array_append(COALESCE(tags,'{}'),'legend')
   WHERE category IN ('player','woman') AND fame>=99
     AND public.card_has_verified_honours_for_category(facts,category)
     AND NOT COALESCE(tags,'{}') && ARRAY['legend'];

  RETURN QUERY
    SELECT CASE WHEN c.category='player' THEN 'player' WHEN c.category='woman' THEN 'woman' ELSE 'other' END,
           count(*),
           count(*) FILTER (WHERE c.fame IS NULL),
           count(*) FILTER (WHERE c.fame_home IS NULL),
           count(*) FILTER (WHERE c.fame_world IS NULL)
    FROM public.cards c
    WHERE c.active
    GROUP BY 1;
END;
$refresh_fame$;

COMMENT ON FUNCTION public.refresh_card_fame()
  IS 'Global/world fame requires a completed all-language pageview pass; scoped home-language evidence feeds fame_home only.';

-- Replacing an existing function preserves its ACL. The legacy function was
-- executable by PUBLIC; it updates fame, tiers, and preset tags for the whole
-- deck. Restrict it to the service-role worker that runs cards_fame_refresh.py.
REVOKE ALL ON FUNCTION public.refresh_card_fame() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.refresh_card_fame() TO service_role;

NOTIFY pgrst, 'reload schema';
 THEN
    RETURN false;
  END IF;
  -- Require an explicit timezone so this IMMUTABLE helper is not dependent on
  -- the caller's session TimeZone when parsing the sync timestamp.
  IF v_synced_raw IS NULL OR v_synced_raw !~* '(Z|[+-][0-9]{2}:[0-9]{2})
  EXCEPTION
    WHEN invalid_text_representation OR datetime_field_overflow THEN
      RETURN false;
  END;
  IF v_synced_at IS NULL THEN
    RETURN false;
  END IF;

  IF v_category NOT IN ('player','woman','coach','club') THEN
    RETURN false;
  END IF;

  RETURN EXISTS (
    SELECT 1
    FROM jsonb_array_elements(p_facts->'honours') AS item(value)
    CROSS JOIN LATERAL (
      SELECT COALESCE(item.value->>'count','') AS count_text,
             lower(trim(COALESCE(item.value->>'role',''))) AS honour_role
    ) cv
    WHERE jsonb_typeof(item.value) = 'object'
      AND length(trim(COALESCE(item.value->>'title',''))) >= 3
      AND (
        (v_category IN ('player','woman') AND cv.honour_role IN ('','player'))
        OR (v_category='coach' AND cv.honour_role='manager')
        OR (v_category='club' AND cv.honour_role IN ('','club','team'))
      )
      AND lower(trim(COALESCE(item.value->>'kind',''))) IN ('team','personal')
      AND CASE
            WHEN cv.count_text = '' THEN true
            WHEN cv.count_text ~ '^[0-9]{1,9}$' THEN cv.count_text::integer >= 1
            ELSE false
          END
      AND COALESCE(item.value->>'title','') !~* '\{\{|\}\}|\|url\s*=|https?://'
      AND COALESCE(item.value->>'title','') !~* 'финалист|полуфиналист|вице-чемпион|серебряный приз[её]р|бронзовый приз[её]р|второе место|третье место|третий игрок|silver medalist|silver medallist|bronze medalist|bronze medallist|third.?place|third.?placed|semi.?finalist|участник|номинант|runner.?up|finalist|participant|nominee'
      AND lower(trim(both ' «»„“.,:;!?' from COALESCE(item.value->>'title','')))
          NOT IN ('награда','награды','награда «»','итого','всего за карьеру','career total','career totals','total')
  );
EXCEPTION
  WHEN invalid_text_representation OR numeric_value_out_of_range OR datetime_field_overflow THEN
    RETURN false;
END;
$category_honours$;

CREATE OR REPLACE FUNCTION public.card_tier_for_signals(
  p_category text,
  p_fame smallint,
  p_market_value_eur bigint,
  p_market_value_at date,
  p_born_on date,
  p_facts jsonb,
  p_pageviews_status text,
  p_existing_tier text
)
RETURNS text
LANGUAGE plpgsql
STABLE
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_base text;
  v_value_tier text := 'common';
  v_age integer;
  v_has_honours boolean := public.card_has_verified_honours_for_category(p_facts,p_category);
BEGIN
  IF p_existing_tier = 'icon' THEN
    RETURN 'icon';
  END IF;

  v_base := CASE
    WHEN p_fame >= 99 AND v_has_honours THEN 'legendary'
    WHEN p_fame >= 95 THEN 'epic'
    WHEN p_fame >= 75 THEN 'rare'
    WHEN p_category IN ('player','woman')
      AND p_fame IS NULL
      AND COALESCE(p_pageviews_status, 'pending') IN ('pending','partial','scoped','unresolved','complete')
      THEN 'unranked'
    ELSE 'common'
  END;

  IF p_category NOT IN ('player', 'woman')
     OR p_market_value_eur IS NULL
     OR p_market_value_at IS NULL
     OR p_market_value_at > current_date
     OR p_market_value_at < current_date - 548 THEN
    RETURN v_base;
  END IF;

  IF p_born_on IS NOT NULL THEN
    v_age := extract(year from age(current_date, p_born_on))::integer;
  END IF;

  IF p_market_value_eur >= 100000000 THEN
    v_value_tier := 'epic';
  ELSIF v_age BETWEEN 16 AND 20 AND p_market_value_eur >= 20000000 THEN
    v_value_tier := 'prospect';
  ELSIF v_age BETWEEN 21 AND 23 AND p_market_value_eur >= 40000000 THEN
    v_value_tier := 'prospect';
  ELSIF p_market_value_eur >= 50000000 THEN
    v_value_tier := 'rare';
  END IF;

  IF v_base = 'legendary' THEN
    RETURN 'legendary';
  ELSIF v_base = 'epic' OR v_value_tier = 'epic' THEN
    RETURN 'epic';
  ELSIF v_value_tier = 'prospect' THEN
    RETURN 'prospect';
  ELSIF v_base = 'rare' OR v_value_tier = 'rare' THEN
    RETURN 'rare';
  ELSIF v_base = 'unranked' THEN
    RETURN 'unranked';
  END IF;

  RETURN 'common';
END;
$$;

CREATE OR REPLACE FUNCTION public.sync_card_tier_from_signals()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  NEW.tier := public.card_tier_for_signals(
    NEW.category,
    NEW.fame,
    NEW.market_value_eur,
    NEW.market_value_at,
    NEW.born_on,
    NEW.facts,
    NEW.pageviews_status,
    NEW.tier
  );
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS cards_sync_tier_on_insert ON public.cards;
DROP TRIGGER IF EXISTS cards_sync_tier_on_update ON public.cards;

CREATE TRIGGER cards_sync_tier_on_insert
BEFORE INSERT ON public.cards
FOR EACH ROW EXECUTE FUNCTION public.sync_card_tier_from_signals();

CREATE TRIGGER cards_sync_tier_on_update
BEFORE UPDATE OF tier, fame, market_value_eur, market_value_at, born_on,
                 category, facts, pageviews_status, name, wikidata_qid, country
ON public.cards
FOR EACH ROW EXECUTE FUNCTION public.sync_card_tier_from_signals();

-- Remove the legacy signature so no caller can silently use a rule without
-- collection status.
DROP FUNCTION IF EXISTS public.card_tier_for_signals(text, smallint, bigint, date, date, jsonb, text);

UPDATE public.cards c
   SET tier = public.card_tier_for_signals(
     c.category, c.fame, c.market_value_eur, c.market_value_at, c.born_on,
     c.facts, c.pageviews_status, c.tier
   )
 WHERE c.tier IS DISTINCT FROM public.card_tier_for_signals(
     c.category, c.fame, c.market_value_eur, c.market_value_at, c.born_on,
     c.facts, c.pageviews_status, c.tier
   );

COMMENT ON FUNCTION public.card_tier_for_signals(text, smallint, bigint, date, date, jsonb, text, text)
  IS 'Popularity and market-value tier; active player with null Fame and incomplete Wikimedia pageview collection is unranked, not Common.';


-- Fame/global and Fame/world are ranked only after the all-language pass.
-- A home-only scoped pass may populate fame_home, but it cannot compete in the
-- global percentile against cards that have a complete world-language census.
CREATE OR REPLACE FUNCTION public.refresh_card_fame()
RETURNS TABLE(family text, n_cards bigint, no_data bigint, no_home bigint, no_world bigint)
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $refresh_fame$
DECLARE
  min_cohort constant integer := 10;
BEGIN
  WITH metric AS (
    SELECT
      c.id,
      CASE WHEN c.category = 'player' THEN 'player' WHEN c.category = 'woman' THEN 'woman' ELSE 'other' END AS fam,
      CASE WHEN c.category NOT IN ('player','woman') OR c.pageviews_status IN ('complete','no_data')
           THEN GREATEST(COALESCE(c.pageviews,0),COALESCE(pv.mx,0))
           ELSE 0 END AS v_max,
      CASE WHEN c.category NOT IN ('player','woman') OR c.pageviews_status IN ('complete','no_data')
           THEN GREATEST(COALESCE(c.pageviews,0),COALESCE(pv.total,0))
           ELSE 0 END AS v_world,
      hm.lang AS home_lang,
      COALESCE(hm.mx,0) AS v_home
    FROM public.cards c
    LEFT JOIN LATERAL (
      SELECT max(e.v::bigint) AS mx, sum(e.v::bigint) AS total
      FROM jsonb_each_text(COALESCE(c.pageviews_i18n,'{}'::jsonb)) AS e(k,v)
    ) pv ON true
    LEFT JOIN LATERAL (
      SELECT s.lang, max(s.views) AS mx
      FROM (
        SELECT w.lang, e.v::bigint AS views
        FROM jsonb_each_text(COALESCE(c.pageviews_i18n,'{}'::jsonb)) AS e(k,v)
        JOIN public.country_wiki_lang w
          ON w.lang=e.k AND w.country_code=c.country
        UNION ALL
        SELECT 'ru', COALESCE(c.pageviews,0)
        WHERE COALESCE(c.pageviews,0)>0
          AND EXISTS (
            SELECT 1 FROM public.country_wiki_lang w
            WHERE w.country_code=c.country AND w.lang='ru'
          )
      ) s
      WHERE c.category NOT IN ('player','woman')
         OR c.pageviews_status IN ('scoped','complete','no_data')
      GROUP BY s.lang
      ORDER BY 2 DESC
      LIMIT 1
    ) hm ON true
    WHERE c.active
  ), cohort AS (
    SELECT fam, home_lang, count(*) AS n
    FROM metric
    WHERE v_home>0
    GROUP BY fam, home_lang
  ), ranked AS (
    SELECT m.id,
      CASE WHEN m.v_max=0 THEN NULL ELSE
        round(100*percent_rank() OVER (
          PARTITION BY m.fam,(m.v_max>0) ORDER BY m.v_max
        ))::smallint END AS fame,
      CASE WHEN m.v_world=0 THEN NULL ELSE
        round(100*percent_rank() OVER (
          PARTITION BY m.fam,(m.v_world>0) ORDER BY m.v_world
        ))::smallint END AS fame_world,
      CASE WHEN m.v_home=0 OR co.n IS NULL OR co.n<min_cohort THEN NULL ELSE
        round(100*percent_rank() OVER (
          PARTITION BY m.fam,m.home_lang,(m.v_home>0) ORDER BY m.v_home
        ))::smallint END AS fame_home
    FROM metric m
    LEFT JOIN cohort co ON co.fam=m.fam AND co.home_lang=m.home_lang
  )
  UPDATE public.cards c
     SET fame=CASE
           WHEN c.category NOT IN ('player','woman')
             OR c.pageviews_status IN ('complete','no_data') THEN r.fame
           ELSE c.fame
         END,
         fame_world=CASE
           WHEN c.category NOT IN ('player','woman')
             OR c.pageviews_status IN ('complete','no_data') THEN r.fame_world
           ELSE c.fame_world
         END,
         fame_home=CASE
           WHEN c.category NOT IN ('player','woman')
             OR c.pageviews_status IN ('scoped','complete','no_data') THEN r.fame_home
           ELSE c.fame_home
         END
    FROM ranked r
   WHERE r.id=c.id
     AND (
       (
         (c.category NOT IN ('player','woman') OR c.pageviews_status IN ('complete','no_data'))
         AND (c.fame IS DISTINCT FROM r.fame OR c.fame_world IS DISTINCT FROM r.fame_world)
       )
       OR (
         (c.category NOT IN ('player','woman') OR c.pageviews_status IN ('scoped','complete','no_data'))
         AND c.fame_home IS DISTINCT FROM r.fame_home
       )
     );

  UPDATE public.cards
     SET fame=NULL, fame_world=NULL, fame_home=NULL
   WHERE NOT active
     AND (fame IS NOT NULL OR fame_world IS NOT NULL OR fame_home IS NOT NULL);

  UPDATE public.cards c
     SET tier=public.card_tier_for_signals(
       c.category,c.fame,c.market_value_eur,c.market_value_at,c.born_on,
       c.facts,c.pageviews_status,c.tier
     )
   WHERE c.tier IS DISTINCT FROM public.card_tier_for_signals(
       c.category,c.fame,c.market_value_eur,c.market_value_at,c.born_on,
       c.facts,c.pageviews_status,c.tier
     );

  UPDATE public.cards
     SET tags=(SELECT array_agg(t) FROM unnest(tags) t WHERE t<>'star')
   WHERE tags && ARRAY['star'];

  UPDATE public.cards
     SET tags=(SELECT array_agg(t) FROM unnest(tags) t WHERE t<>'legend')
   WHERE tags && ARRAY['legend']
     AND (fame IS NULL OR fame<99 OR category NOT IN ('player','woman')
          OR NOT public.card_has_verified_honours_for_category(facts,category));

  UPDATE public.cards
     SET tags=array_append(COALESCE(tags,'{}'),'legend')
   WHERE category IN ('player','woman') AND fame>=99
     AND public.card_has_verified_honours_for_category(facts,category)
     AND NOT COALESCE(tags,'{}') && ARRAY['legend'];

  RETURN QUERY
    SELECT CASE WHEN c.category='player' THEN 'player' WHEN c.category='woman' THEN 'woman' ELSE 'other' END,
           count(*),
           count(*) FILTER (WHERE c.fame IS NULL),
           count(*) FILTER (WHERE c.fame_home IS NULL),
           count(*) FILTER (WHERE c.fame_world IS NULL)
    FROM public.cards c
    WHERE c.active
    GROUP BY 1;
END;
$refresh_fame$;

COMMENT ON FUNCTION public.refresh_card_fame()
  IS 'Global/world fame requires a completed all-language pageview pass; scoped home-language evidence feeds fame_home only.';

-- Replacing an existing function preserves its ACL. The legacy function was
-- executable by PUBLIC; it updates fame, tiers, and preset tags for the whole
-- deck. Restrict it to the service-role worker that runs cards_fame_refresh.py.
REVOKE ALL ON FUNCTION public.refresh_card_fame() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.refresh_card_fame() TO service_role;

NOTIFY pgrst, 'reload schema';
 THEN
    RETURN false;
  END IF;
  BEGIN
    v_synced_at := v_synced_raw::timestamptz;
  EXCEPTION
    WHEN invalid_text_representation OR datetime_field_overflow THEN
      RETURN false;
  END;
  IF v_synced_at IS NULL THEN
    RETURN false;
  END IF;

  IF v_category NOT IN ('player','woman','coach','club') THEN
    RETURN false;
  END IF;

  RETURN EXISTS (
    SELECT 1
    FROM jsonb_array_elements(p_facts->'honours') AS item(value)
    CROSS JOIN LATERAL (
      SELECT COALESCE(item.value->>'count','') AS count_text,
             lower(trim(COALESCE(item.value->>'role',''))) AS honour_role
    ) cv
    WHERE jsonb_typeof(item.value) = 'object'
      AND length(trim(COALESCE(item.value->>'title',''))) >= 3
      AND (
        (v_category IN ('player','woman') AND cv.honour_role IN ('','player'))
        OR (v_category='coach' AND cv.honour_role='manager')
        OR (v_category='club' AND cv.honour_role IN ('','club','team'))
      )
      AND lower(trim(COALESCE(item.value->>'kind',''))) IN ('team','personal')
      AND CASE
            WHEN cv.count_text = '' THEN true
            WHEN cv.count_text ~ '^[0-9]{1,9}$' THEN cv.count_text::integer >= 1
            ELSE false
          END
      AND COALESCE(item.value->>'title','') !~* '\{\{|\}\}|\|url\s*=|https?://'
      AND COALESCE(item.value->>'title','') !~* 'финалист|полуфиналист|вице-чемпион|серебряный приз[её]р|бронзовый приз[её]р|второе место|третье место|третий игрок|silver medalist|silver medallist|bronze medalist|bronze medallist|third.?place|third.?placed|semi.?finalist|участник|номинант|runner.?up|finalist|participant|nominee'
      AND lower(trim(both ' «»„“.,:;!?' from COALESCE(item.value->>'title','')))
          NOT IN ('награда','награды','награда «»','итого','всего за карьеру','career total','career totals','total')
  );
EXCEPTION
  WHEN invalid_text_representation OR numeric_value_out_of_range OR datetime_field_overflow THEN
    RETURN false;
END;
$category_honours$;

CREATE OR REPLACE FUNCTION public.card_tier_for_signals(
  p_category text,
  p_fame smallint,
  p_market_value_eur bigint,
  p_market_value_at date,
  p_born_on date,
  p_facts jsonb,
  p_pageviews_status text,
  p_existing_tier text
)
RETURNS text
LANGUAGE plpgsql
STABLE
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_base text;
  v_value_tier text := 'common';
  v_age integer;
  v_has_honours boolean := public.card_has_verified_honours_for_category(p_facts,p_category);
BEGIN
  IF p_existing_tier = 'icon' THEN
    RETURN 'icon';
  END IF;

  v_base := CASE
    WHEN p_fame >= 99 AND v_has_honours THEN 'legendary'
    WHEN p_fame >= 95 THEN 'epic'
    WHEN p_fame >= 75 THEN 'rare'
    WHEN p_category IN ('player','woman')
      AND p_fame IS NULL
      AND COALESCE(p_pageviews_status, 'pending') IN ('pending','partial','scoped','unresolved','complete')
      THEN 'unranked'
    ELSE 'common'
  END;

  IF p_category NOT IN ('player', 'woman')
     OR p_market_value_eur IS NULL
     OR p_market_value_at IS NULL
     OR p_market_value_at > current_date
     OR p_market_value_at < current_date - 548 THEN
    RETURN v_base;
  END IF;

  IF p_born_on IS NOT NULL THEN
    v_age := extract(year from age(current_date, p_born_on))::integer;
  END IF;

  IF p_market_value_eur >= 100000000 THEN
    v_value_tier := 'epic';
  ELSIF v_age BETWEEN 16 AND 20 AND p_market_value_eur >= 20000000 THEN
    v_value_tier := 'prospect';
  ELSIF v_age BETWEEN 21 AND 23 AND p_market_value_eur >= 40000000 THEN
    v_value_tier := 'prospect';
  ELSIF p_market_value_eur >= 50000000 THEN
    v_value_tier := 'rare';
  END IF;

  IF v_base = 'legendary' THEN
    RETURN 'legendary';
  ELSIF v_base = 'epic' OR v_value_tier = 'epic' THEN
    RETURN 'epic';
  ELSIF v_value_tier = 'prospect' THEN
    RETURN 'prospect';
  ELSIF v_base = 'rare' OR v_value_tier = 'rare' THEN
    RETURN 'rare';
  ELSIF v_base = 'unranked' THEN
    RETURN 'unranked';
  END IF;

  RETURN 'common';
END;
$$;

CREATE OR REPLACE FUNCTION public.sync_card_tier_from_signals()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  NEW.tier := public.card_tier_for_signals(
    NEW.category,
    NEW.fame,
    NEW.market_value_eur,
    NEW.market_value_at,
    NEW.born_on,
    NEW.facts,
    NEW.pageviews_status,
    NEW.tier
  );
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS cards_sync_tier_on_insert ON public.cards;
DROP TRIGGER IF EXISTS cards_sync_tier_on_update ON public.cards;

CREATE TRIGGER cards_sync_tier_on_insert
BEFORE INSERT ON public.cards
FOR EACH ROW EXECUTE FUNCTION public.sync_card_tier_from_signals();

CREATE TRIGGER cards_sync_tier_on_update
BEFORE UPDATE OF tier, fame, market_value_eur, market_value_at, born_on,
                 category, facts, pageviews_status, name, wikidata_qid, country
ON public.cards
FOR EACH ROW EXECUTE FUNCTION public.sync_card_tier_from_signals();

-- Remove the legacy signature so no caller can silently use a rule without
-- collection status.
DROP FUNCTION IF EXISTS public.card_tier_for_signals(text, smallint, bigint, date, date, jsonb, text);

UPDATE public.cards c
   SET tier = public.card_tier_for_signals(
     c.category, c.fame, c.market_value_eur, c.market_value_at, c.born_on,
     c.facts, c.pageviews_status, c.tier
   )
 WHERE c.tier IS DISTINCT FROM public.card_tier_for_signals(
     c.category, c.fame, c.market_value_eur, c.market_value_at, c.born_on,
     c.facts, c.pageviews_status, c.tier
   );

COMMENT ON FUNCTION public.card_tier_for_signals(text, smallint, bigint, date, date, jsonb, text, text)
  IS 'Popularity and market-value tier; active player with null Fame and incomplete Wikimedia pageview collection is unranked, not Common.';


-- Fame/global and Fame/world are ranked only after the all-language pass.
-- A home-only scoped pass may populate fame_home, but it cannot compete in the
-- global percentile against cards that have a complete world-language census.
CREATE OR REPLACE FUNCTION public.refresh_card_fame()
RETURNS TABLE(family text, n_cards bigint, no_data bigint, no_home bigint, no_world bigint)
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $refresh_fame$
DECLARE
  min_cohort constant integer := 10;
BEGIN
  WITH metric AS (
    SELECT
      c.id,
      CASE WHEN c.category = 'player' THEN 'player' WHEN c.category = 'woman' THEN 'woman' ELSE 'other' END AS fam,
      CASE WHEN c.category NOT IN ('player','woman') OR c.pageviews_status IN ('complete','no_data')
           THEN GREATEST(COALESCE(c.pageviews,0),COALESCE(pv.mx,0))
           ELSE 0 END AS v_max,
      CASE WHEN c.category NOT IN ('player','woman') OR c.pageviews_status IN ('complete','no_data')
           THEN GREATEST(COALESCE(c.pageviews,0),COALESCE(pv.total,0))
           ELSE 0 END AS v_world,
      hm.lang AS home_lang,
      COALESCE(hm.mx,0) AS v_home
    FROM public.cards c
    LEFT JOIN LATERAL (
      SELECT max(e.v::bigint) AS mx, sum(e.v::bigint) AS total
      FROM jsonb_each_text(COALESCE(c.pageviews_i18n,'{}'::jsonb)) AS e(k,v)
    ) pv ON true
    LEFT JOIN LATERAL (
      SELECT s.lang, max(s.views) AS mx
      FROM (
        SELECT w.lang, e.v::bigint AS views
        FROM jsonb_each_text(COALESCE(c.pageviews_i18n,'{}'::jsonb)) AS e(k,v)
        JOIN public.country_wiki_lang w
          ON w.lang=e.k AND w.country_code=c.country
        UNION ALL
        SELECT 'ru', COALESCE(c.pageviews,0)
        WHERE COALESCE(c.pageviews,0)>0
          AND EXISTS (
            SELECT 1 FROM public.country_wiki_lang w
            WHERE w.country_code=c.country AND w.lang='ru'
          )
      ) s
      WHERE c.category NOT IN ('player','woman')
         OR c.pageviews_status IN ('scoped','complete','no_data')
      GROUP BY s.lang
      ORDER BY 2 DESC
      LIMIT 1
    ) hm ON true
    WHERE c.active
  ), cohort AS (
    SELECT fam, home_lang, count(*) AS n
    FROM metric
    WHERE v_home>0
    GROUP BY fam, home_lang
  ), ranked AS (
    SELECT m.id,
      CASE WHEN m.v_max=0 THEN NULL ELSE
        round(100*percent_rank() OVER (
          PARTITION BY m.fam,(m.v_max>0) ORDER BY m.v_max
        ))::smallint END AS fame,
      CASE WHEN m.v_world=0 THEN NULL ELSE
        round(100*percent_rank() OVER (
          PARTITION BY m.fam,(m.v_world>0) ORDER BY m.v_world
        ))::smallint END AS fame_world,
      CASE WHEN m.v_home=0 OR co.n IS NULL OR co.n<min_cohort THEN NULL ELSE
        round(100*percent_rank() OVER (
          PARTITION BY m.fam,m.home_lang,(m.v_home>0) ORDER BY m.v_home
        ))::smallint END AS fame_home
    FROM metric m
    LEFT JOIN cohort co ON co.fam=m.fam AND co.home_lang=m.home_lang
  )
  UPDATE public.cards c
     SET fame=CASE
           WHEN c.category NOT IN ('player','woman')
             OR c.pageviews_status IN ('complete','no_data') THEN r.fame
           ELSE c.fame
         END,
         fame_world=CASE
           WHEN c.category NOT IN ('player','woman')
             OR c.pageviews_status IN ('complete','no_data') THEN r.fame_world
           ELSE c.fame_world
         END,
         fame_home=CASE
           WHEN c.category NOT IN ('player','woman')
             OR c.pageviews_status IN ('scoped','complete','no_data') THEN r.fame_home
           ELSE c.fame_home
         END
    FROM ranked r
   WHERE r.id=c.id
     AND (
       (
         (c.category NOT IN ('player','woman') OR c.pageviews_status IN ('complete','no_data'))
         AND (c.fame IS DISTINCT FROM r.fame OR c.fame_world IS DISTINCT FROM r.fame_world)
       )
       OR (
         (c.category NOT IN ('player','woman') OR c.pageviews_status IN ('scoped','complete','no_data'))
         AND c.fame_home IS DISTINCT FROM r.fame_home
       )
     );

  UPDATE public.cards
     SET fame=NULL, fame_world=NULL, fame_home=NULL
   WHERE NOT active
     AND (fame IS NOT NULL OR fame_world IS NOT NULL OR fame_home IS NOT NULL);

  UPDATE public.cards c
     SET tier=public.card_tier_for_signals(
       c.category,c.fame,c.market_value_eur,c.market_value_at,c.born_on,
       c.facts,c.pageviews_status,c.tier
     )
   WHERE c.tier IS DISTINCT FROM public.card_tier_for_signals(
       c.category,c.fame,c.market_value_eur,c.market_value_at,c.born_on,
       c.facts,c.pageviews_status,c.tier
     );

  UPDATE public.cards
     SET tags=(SELECT array_agg(t) FROM unnest(tags) t WHERE t<>'star')
   WHERE tags && ARRAY['star'];

  UPDATE public.cards
     SET tags=(SELECT array_agg(t) FROM unnest(tags) t WHERE t<>'legend')
   WHERE tags && ARRAY['legend']
     AND (fame IS NULL OR fame<99 OR category NOT IN ('player','woman')
          OR NOT public.card_has_verified_honours_for_category(facts,category));

  UPDATE public.cards
     SET tags=array_append(COALESCE(tags,'{}'),'legend')
   WHERE category IN ('player','woman') AND fame>=99
     AND public.card_has_verified_honours_for_category(facts,category)
     AND NOT COALESCE(tags,'{}') && ARRAY['legend'];

  RETURN QUERY
    SELECT CASE WHEN c.category='player' THEN 'player' WHEN c.category='woman' THEN 'woman' ELSE 'other' END,
           count(*),
           count(*) FILTER (WHERE c.fame IS NULL),
           count(*) FILTER (WHERE c.fame_home IS NULL),
           count(*) FILTER (WHERE c.fame_world IS NULL)
    FROM public.cards c
    WHERE c.active
    GROUP BY 1;
END;
$refresh_fame$;

COMMENT ON FUNCTION public.refresh_card_fame()
  IS 'Global/world fame requires a completed all-language pageview pass; scoped home-language evidence feeds fame_home only.';

-- Replacing an existing function preserves its ACL. The legacy function was
-- executable by PUBLIC; it updates fame, tiers, and preset tags for the whole
-- deck. Restrict it to the service-role worker that runs cards_fame_refresh.py.
REVOKE ALL ON FUNCTION public.refresh_card_fame() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.refresh_card_fame() TO service_role;

NOTIFY pgrst, 'reload schema';
