-- Fame collection state and evidence-backed card rarity.
-- Missing source observations are Unranked, never silently treated as Common.

ALTER TABLE public.cards
  ADD COLUMN IF NOT EXISTS pageviews_checked_at timestamptz,
  ADD COLUMN IF NOT EXISTS pageviews_world_checked_at timestamptz,
  ADD COLUMN IF NOT EXISTS pageviews_status text NOT NULL DEFAULT 'pending';

ALTER TABLE public.cards DROP CONSTRAINT IF EXISTS cards_pageviews_status_check;
ALTER TABLE public.cards
  ADD CONSTRAINT cards_pageviews_status_check
  CHECK (pageviews_status IN ('pending','partial','scoped','unresolved','complete','no_data'));

COMMENT ON COLUMN public.cards.pageviews_checked_at IS
  'Last Wikimedia collection attempt (including home-language and partial retries) for the current card identity.';
COMMENT ON COLUMN public.cards.pageviews_world_checked_at IS
  'Last fully completed all-language Wikimedia snapshot; this timestamp controls the rolling Fame refresh.';
COMMENT ON COLUMN public.cards.pageviews_status IS
  'Pageview evidence state: pending/partial/scoped/unresolved are not global Fame; complete/no_data mean the all-language pass finished.';

-- These indexes match the two queue access paths used by cards_pageviews_world.py.
DROP INDEX IF EXISTS public.cards_pageviews_queue_idx;
CREATE INDEX IF NOT EXISTS cards_pageviews_queue_attempt_idx
  ON public.cards (pageviews_status, pageviews_checked_at ASC NULLS FIRST, fame ASC NULLS FIRST, id)
  WHERE active AND category IN ('player','woman');
CREATE INDEX IF NOT EXISTS cards_pageviews_queue_world_idx
  ON public.cards (pageviews_status, pageviews_world_checked_at ASC NULLS FIRST,
                   pageviews_checked_at ASC NULLS FIRST, id)
  WHERE active AND category IN ('player','woman');

-- Keep existing Fame as historical evidence, but mark its incomplete language
-- coverage so it is selected for a full world-language snapshot.
UPDATE public.cards
   SET pageviews_status='scoped'
 WHERE category IN ('player','woman')
   AND fame IS NOT NULL
   AND pageviews_status='pending';

CREATE OR REPLACE FUNCTION public.invalidate_card_pageviews_on_identity_change()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $identity$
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
    NEW.pageviews_checked_at := NULL;
    NEW.fame_home := NULL;
  END IF;
  RETURN NEW;
END;
$identity$;

DROP TRIGGER IF EXISTS cards_invalidate_pageviews_on_identity_change ON public.cards;
CREATE TRIGGER cards_invalidate_pageviews_on_identity_change
BEFORE UPDATE OF name, wikidata_qid, category, country ON public.cards
FOR EACH ROW EXECUTE FUNCTION public.invalidate_card_pageviews_on_identity_change();

CREATE OR REPLACE FUNCTION public.clear_invalid_card_wikidata_ids(p_rows jsonb)
RETURNS integer
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $clear_qid$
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
$clear_qid$;

REVOKE ALL ON FUNCTION public.clear_invalid_card_wikidata_ids(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.clear_invalid_card_wikidata_ids(jsonb) TO service_role;

CREATE OR REPLACE FUNCTION public.merge_card_pageviews(p_rows jsonb)
RETURNS TABLE(written integer, seen integer)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $merge_pageviews$
DECLARE
  v_written integer;
  v_seen integer;
BEGIN
  WITH src AS (
    SELECT
      (r->>'card_id')::uuid AS card_id,
      CASE WHEN jsonb_typeof(r->'views')='object' THEN r->'views' ELSE '{}'::jsonb END AS views,
      COALESCE(NULLIF(r->>'status',''),'partial') AS status,
      COALESCE((r->>'replace')::boolean,false) AS replace_views,
      COALESCE((r->>'reset')::boolean,false) AS reset_views,
      COALESCE((r->>'world_complete')::boolean,false) AS world_complete,
      (r ? 'expected_qid') AS has_expected_qid,
      r->>'expected_qid' AS expected_qid,
      CASE WHEN jsonb_typeof(r->'remove_languages')='array'
           THEN ARRAY(SELECT jsonb_array_elements_text(r->'remove_languages'))
           ELSE ARRAY[]::text[] END AS remove_languages
    FROM jsonb_array_elements(COALESCE(p_rows,'[]'::jsonb)) r
    WHERE r->>'card_id' IS NOT NULL
  ), updated AS (
    UPDATE public.cards c
       SET pageviews_i18n = CASE
             WHEN s.replace_views OR s.reset_views THEN s.views
             ELSE (COALESCE(c.pageviews_i18n,'{}'::jsonb) - s.remove_languages) || s.views
           END,
           pageviews_checked_at = now(),
           pageviews_world_checked_at = CASE WHEN s.world_complete THEN now()
                                              ELSE c.pageviews_world_checked_at END,
           pageviews_status = s.status,
           fame = CASE WHEN s.reset_views THEN NULL ELSE c.fame END,
           fame_home = CASE WHEN s.reset_views THEN NULL ELSE c.fame_home END,
           fame_world = CASE WHEN s.reset_views THEN NULL ELSE c.fame_world END,
           pageviews = CASE
             WHEN s.status='unresolved' OR s.reset_views THEN NULL
             WHEN s.status IN ('complete','no_data') THEN
               CASE WHEN s.views ? 'ru' THEN NULLIF(s.views->>'ru','')::bigint ELSE 0::bigint END
             WHEN s.views ? 'ru' THEN NULLIF(s.views->>'ru','')::bigint
             ELSE c.pageviews
           END
      FROM src s
     WHERE c.id=s.card_id
       AND (NOT s.has_expected_qid OR c.wikidata_qid IS NOT DISTINCT FROM s.expected_qid)
    RETURNING c.id
  )
  SELECT (SELECT count(*)::integer FROM updated),
         (SELECT count(*)::integer FROM src)
    INTO v_written, v_seen;
  RETURN QUERY SELECT COALESCE(v_written,0), COALESCE(v_seen,0);
END;
$merge_pageviews$;

REVOKE ALL ON FUNCTION public.merge_card_pageviews(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.merge_card_pageviews(jsonb) TO service_role;

-- Legacy general-purpose helper retained for other callers. Automatic
-- Legendary assignment uses the stricter category-aware helper below.
CREATE OR REPLACE FUNCTION public.card_has_verified_honours(p_facts jsonb)
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
SET search_path = pg_catalog, public
AS $generic_honours$
BEGIN
  IF jsonb_typeof(p_facts->'honours') IS DISTINCT FROM 'array' THEN
    RETURN false;
  END IF;

  RETURN EXISTS (
    SELECT 1
      FROM jsonb_array_elements(p_facts->'honours') AS item(value)
     WHERE jsonb_typeof(item.value) = 'object'
       AND length(trim(COALESCE(item.value->>'title', ''))) >= 3
       AND CASE
             WHEN COALESCE(item.value->>'count', '') ~ '^[0-9]+$'
               THEN (item.value->>'count')::integer >= 1
             WHEN COALESCE(item.value->>'count', '') = '' THEN true
             ELSE false
           END
       AND COALESCE(item.value->>'title', '') !~* '\{\{|\}\}|\|url\s*=|https?://'
       AND COALESCE(item.value->>'title', '') !~* 'финалист|вице-чемпион|серебряный приз[её]р|бронзовый приз[её]р|участник|номинант|runner.?up|finalist|participant|nominee'
       AND lower(btrim(COALESCE(item.value->>'title','')))
           NOT IN ('награда', 'награды', 'награда «»')
  );
EXCEPTION
  WHEN invalid_text_representation OR numeric_value_out_of_range THEN
    RETURN false;
END;
$generic_honours$;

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

  IF v_source IS NULL OR v_source !~* '^https?://[^[:space:]]+$' THEN
    RETURN false;
  END IF;

  -- Require a complete timestamp and explicit timezone before casting.
  -- This prevents strings such as "not-a-date" from passing a loose suffix test.
  IF v_synced_raw IS NULL OR v_synced_raw !~*
       '^[0-9]{4}-[0-9]{2}-[0-9]{2}[ T][0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]+)?(Z|[+-][0-9]{2}(:?[0-9]{2})?)$' THEN
    RETURN false;
  END IF;

  BEGIN
    v_synced_at := v_synced_raw::timestamptz;
  EXCEPTION
    WHEN invalid_datetime_format OR invalid_text_representation OR datetime_field_overflow THEN
      RETURN false;
  END;

  IF v_synced_at IS NULL THEN
    RETURN false;
  END IF;

  RETURN EXISTS (
    SELECT 1
      FROM jsonb_array_elements(p_facts->'honours') AS item(value)
      CROSS JOIN LATERAL (
        SELECT COALESCE(item.value->>'count','') AS count_text,
               lower(trim(COALESCE(item.value->>'role',''))) AS honour_role
      ) award
     WHERE jsonb_typeof(item.value)='object'
       AND length(trim(COALESCE(item.value->>'title',''))) >= 3
       AND (
         (v_category IN ('player','woman') AND award.honour_role IN ('','player'))
         OR (v_category='coach' AND award.honour_role='manager')
         OR (v_category='club' AND award.honour_role IN ('','club','team'))
       )
       AND lower(trim(COALESCE(item.value->>'kind',''))) IN ('team','personal')
       AND (award.count_text='' OR award.count_text ~ '^[1-9][0-9]{0,8}$')
       AND COALESCE(item.value->>'title','') !~* '\{\{|\}\}|\|url\s*=|https?://'
       AND COALESCE(item.value->>'title','') !~* 'финалист|полуфиналист|вице-чемпион|серебряный приз[её]р|бронзовый приз[её]р|второе место|третье место|участник|номинант|runner.?up|finalist|participant|nominee'
       AND lower(btrim(COALESCE(item.value->>'title',''))) NOT IN
           ('награда','награды','итого','всего за карьеру','career total','career totals','total')
  );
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
AS $card_tier$
DECLARE
  v_base text;
  v_value_tier text := 'common';
  v_age integer;
  v_has_honours boolean := public.card_has_verified_honours_for_category(p_facts,p_category);
BEGIN
  IF p_existing_tier='icon' THEN
    RETURN 'icon';
  END IF;

  v_base := CASE
    WHEN p_fame >= 99 AND v_has_honours THEN 'legendary'
    WHEN p_fame >= 95 THEN 'epic'
    WHEN p_fame >= 75 THEN 'rare'
    WHEN p_category IN ('player','woman')
      AND p_fame IS NULL
      AND COALESCE(p_pageviews_status,'pending') IN ('pending','partial','scoped','unresolved','complete')
      THEN 'unranked'
    ELSE 'common'
  END;

  IF p_category NOT IN ('player','woman')
     OR p_market_value_eur IS NULL
     OR p_market_value_at IS NULL
     OR p_market_value_at > current_date
     OR p_market_value_at < current_date-548 THEN
    RETURN v_base;
  END IF;

  IF p_born_on IS NOT NULL THEN
    v_age := extract(year from age(current_date,p_born_on))::integer;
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

  IF v_base='legendary' THEN RETURN 'legendary';
  ELSIF v_base='epic' OR v_value_tier='epic' THEN RETURN 'epic';
  ELSIF v_value_tier='prospect' THEN RETURN 'prospect';
  ELSIF v_base='rare' OR v_value_tier='rare' THEN RETURN 'rare';
  ELSIF v_base='unranked' THEN RETURN 'unranked';
  END IF;
  RETURN 'common';
END;
$card_tier$;

CREATE OR REPLACE FUNCTION public.sync_card_tier_from_signals()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $sync_tier$
BEGIN
  NEW.tier := public.card_tier_for_signals(
    NEW.category, NEW.fame, NEW.market_value_eur, NEW.market_value_at,
    NEW.born_on, NEW.facts, NEW.pageviews_status, NEW.tier
  );
  RETURN NEW;
END;
$sync_tier$;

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

DROP FUNCTION IF EXISTS public.card_tier_for_signals(text, smallint, bigint, date, date, jsonb, text);

UPDATE public.cards c
   SET tier=public.card_tier_for_signals(
     c.category,c.fame,c.market_value_eur,c.market_value_at,c.born_on,
     c.facts,c.pageviews_status,c.tier
   )
 WHERE c.tier IS DISTINCT FROM public.card_tier_for_signals(
     c.category,c.fame,c.market_value_eur,c.market_value_at,c.born_on,
     c.facts,c.pageviews_status,c.tier
   );

COMMENT ON FUNCTION public.card_tier_for_signals(text,smallint,bigint,date,date,jsonb,text,text)
  IS 'Evidence-backed rarity: incomplete player Fame is Unranked; category-matched sourced honours and current player market value promote tiers.';

CREATE OR REPLACE FUNCTION public.refresh_card_fame()
RETURNS TABLE(family text, n_cards bigint, no_data bigint, no_home bigint, no_world bigint)
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $refresh_fame$
DECLARE
  min_cohort constant integer := 10;
BEGIN
  WITH metric AS (
    SELECT c.id,
      CASE WHEN c.category='player' THEN 'player'
           WHEN c.category='woman' THEN 'woman'
           ELSE 'other' END AS fam,
      CASE WHEN c.category NOT IN ('player','woman')
                 OR c.pageviews_status IN ('complete','no_data')
           THEN GREATEST(COALESCE(c.pageviews,0),COALESCE(pv.mx,0))
           ELSE 0 END AS v_max,
      CASE WHEN c.category NOT IN ('player','woman')
                 OR c.pageviews_status IN ('complete','no_data')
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
      SELECT s.lang,max(s.views) AS mx
      FROM (
        SELECT w.lang,e.v::bigint AS views
        FROM jsonb_each_text(COALESCE(c.pageviews_i18n,'{}'::jsonb)) AS e(k,v)
        JOIN public.country_wiki_lang w ON w.lang=e.k AND w.country_code=c.country
        UNION ALL
        SELECT 'ru',COALESCE(c.pageviews,0)
        WHERE COALESCE(c.pageviews,0)>0
          AND EXISTS (SELECT 1 FROM public.country_wiki_lang w
                      WHERE w.country_code=c.country AND w.lang='ru')
      ) s
      WHERE c.category NOT IN ('player','woman')
         OR c.pageviews_status IN ('scoped','complete','no_data')
      GROUP BY s.lang ORDER BY 2 DESC LIMIT 1
    ) hm ON true
    WHERE c.active
  ), cohort AS (
    SELECT fam,home_lang,count(*) AS n
    FROM metric WHERE v_home>0 GROUP BY fam,home_lang
  ), ranked AS (
    SELECT m.id,
      CASE WHEN m.v_max=0 THEN NULL ELSE
        round(100*percent_rank() OVER (PARTITION BY m.fam,(m.v_max>0) ORDER BY m.v_max))::smallint
      END AS fame,
      CASE WHEN m.v_world=0 THEN NULL ELSE
        round(100*percent_rank() OVER (PARTITION BY m.fam,(m.v_world>0) ORDER BY m.v_world))::smallint
      END AS fame_world,
      CASE WHEN m.v_home=0 OR co.n IS NULL OR co.n<min_cohort THEN NULL ELSE
        round(100*percent_rank() OVER (PARTITION BY m.fam,m.home_lang,(m.v_home>0) ORDER BY m.v_home))::smallint
      END AS fame_home
    FROM metric m
    LEFT JOIN cohort co ON co.fam=m.fam AND co.home_lang=m.home_lang
  )
  UPDATE public.cards c
     SET fame=CASE
           WHEN c.category NOT IN ('player','woman') OR c.pageviews_status IN ('complete','no_data') THEN r.fame
           ELSE c.fame END,
         fame_world=CASE
           WHEN c.category NOT IN ('player','woman') OR c.pageviews_status IN ('complete','no_data') THEN r.fame_world
           ELSE c.fame_world END,
         fame_home=CASE
           WHEN c.category NOT IN ('player','woman') OR c.pageviews_status IN ('scoped','complete','no_data') THEN r.fame_home
           ELSE c.fame_home END
    FROM ranked r
   WHERE r.id=c.id
     AND (
       ((c.category NOT IN ('player','woman') OR c.pageviews_status IN ('complete','no_data'))
         AND (c.fame IS DISTINCT FROM r.fame OR c.fame_world IS DISTINCT FROM r.fame_world))
       OR
       ((c.category NOT IN ('player','woman') OR c.pageviews_status IN ('scoped','complete','no_data'))
         AND c.fame_home IS DISTINCT FROM r.fame_home)
     );

  UPDATE public.cards
     SET fame=NULL,fame_world=NULL,fame_home=NULL
   WHERE NOT active AND (fame IS NOT NULL OR fame_world IS NOT NULL OR fame_home IS NOT NULL);

  UPDATE public.cards c
     SET tier=public.card_tier_for_signals(
       c.category,c.fame,c.market_value_eur,c.market_value_at,c.born_on,c.facts,c.pageviews_status,c.tier
     )
   WHERE c.tier IS DISTINCT FROM public.card_tier_for_signals(
       c.category,c.fame,c.market_value_eur,c.market_value_at,c.born_on,c.facts,c.pageviews_status,c.tier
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
    SELECT CASE WHEN c.category='player' THEN 'player'
                WHEN c.category='woman' THEN 'woman'
                ELSE 'other' END,
           count(*),count(*) FILTER (WHERE c.fame IS NULL),
           count(*) FILTER (WHERE c.fame_home IS NULL),
           count(*) FILTER (WHERE c.fame_world IS NULL)
    FROM public.cards c WHERE c.active GROUP BY 1;
END;
$refresh_fame$;

COMMENT ON FUNCTION public.refresh_card_fame()
  IS 'Global/world Fame requires a completed all-language pageview pass; scoped home-language evidence feeds fame_home only.';

REVOKE ALL ON FUNCTION public.refresh_card_fame() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.refresh_card_fame() TO service_role;

NOTIFY pgrst, 'reload schema';
 THEN
    RETURN false;
  END IF;
  BEGIN
    v_synced_at := v_synced_raw::timestamptz;
  EXCEPTION
    WHEN invalid_datetime_format OR invalid_text_representation OR datetime_field_overflow THEN
      RETURN false;
  END;
  IF v_synced_at IS NULL THEN
    RETURN false;
  END IF;

  RETURN EXISTS (
    SELECT 1
      FROM jsonb_array_elements(p_facts->'honours') AS item(value)
      CROSS JOIN LATERAL (
        SELECT COALESCE(item.value->>'count','') AS count_text,
               lower(trim(COALESCE(item.value->>'role',''))) AS honour_role
      ) award
     WHERE jsonb_typeof(item.value)='object'
       AND length(trim(COALESCE(item.value->>'title',''))) >= 3
       AND (
         (v_category IN ('player','woman') AND award.honour_role IN ('','player'))
         OR (v_category='coach' AND award.honour_role='manager')
         OR (v_category='club' AND award.honour_role IN ('','club','team'))
       )
       AND lower(trim(COALESCE(item.value->>'kind',''))) IN ('team','personal')
       AND (award.count_text='' OR award.count_text ~ '^[1-9][0-9]{0,8}$')
       AND COALESCE(item.value->>'title','') !~* '\{\{|\}\}|\|url\s*=|https?://'
       AND COALESCE(item.value->>'title','') !~* 'финалист|полуфиналист|вице-чемпион|серебряный приз[её]р|бронзовый приз[её]р|второе место|третье место|участник|номинант|runner.?up|finalist|participant|nominee'
       AND lower(btrim(COALESCE(item.value->>'title',''))) NOT IN
           ('награда','награды','итого','всего за карьеру','career total','career totals','total')
  );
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
AS $card_tier$
DECLARE
  v_base text;
  v_value_tier text := 'common';
  v_age integer;
  v_has_honours boolean := public.card_has_verified_honours_for_category(p_facts,p_category);
BEGIN
  IF p_existing_tier='icon' THEN
    RETURN 'icon';
  END IF;

  v_base := CASE
    WHEN p_fame >= 99 AND v_has_honours THEN 'legendary'
    WHEN p_fame >= 95 THEN 'epic'
    WHEN p_fame >= 75 THEN 'rare'
    WHEN p_category IN ('player','woman')
      AND p_fame IS NULL
      AND COALESCE(p_pageviews_status,'pending') IN ('pending','partial','scoped','unresolved','complete')
      THEN 'unranked'
    ELSE 'common'
  END;

  IF p_category NOT IN ('player','woman')
     OR p_market_value_eur IS NULL
     OR p_market_value_at IS NULL
     OR p_market_value_at > current_date
     OR p_market_value_at < current_date-548 THEN
    RETURN v_base;
  END IF;

  IF p_born_on IS NOT NULL THEN
    v_age := extract(year from age(current_date,p_born_on))::integer;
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

  IF v_base='legendary' THEN RETURN 'legendary';
  ELSIF v_base='epic' OR v_value_tier='epic' THEN RETURN 'epic';
  ELSIF v_value_tier='prospect' THEN RETURN 'prospect';
  ELSIF v_base='rare' OR v_value_tier='rare' THEN RETURN 'rare';
  ELSIF v_base='unranked' THEN RETURN 'unranked';
  END IF;
  RETURN 'common';
END;
$card_tier$;

CREATE OR REPLACE FUNCTION public.sync_card_tier_from_signals()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $sync_tier$
BEGIN
  NEW.tier := public.card_tier_for_signals(
    NEW.category, NEW.fame, NEW.market_value_eur, NEW.market_value_at,
    NEW.born_on, NEW.facts, NEW.pageviews_status, NEW.tier
  );
  RETURN NEW;
END;
$sync_tier$;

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

DROP FUNCTION IF EXISTS public.card_tier_for_signals(text, smallint, bigint, date, date, jsonb, text);

UPDATE public.cards c
   SET tier=public.card_tier_for_signals(
     c.category,c.fame,c.market_value_eur,c.market_value_at,c.born_on,
     c.facts,c.pageviews_status,c.tier
   )
 WHERE c.tier IS DISTINCT FROM public.card_tier_for_signals(
     c.category,c.fame,c.market_value_eur,c.market_value_at,c.born_on,
     c.facts,c.pageviews_status,c.tier
   );

COMMENT ON FUNCTION public.card_tier_for_signals(text,smallint,bigint,date,date,jsonb,text,text)
  IS 'Evidence-backed rarity: incomplete player Fame is Unranked; category-matched sourced honours and current player market value promote tiers.';

CREATE OR REPLACE FUNCTION public.refresh_card_fame()
RETURNS TABLE(family text, n_cards bigint, no_data bigint, no_home bigint, no_world bigint)
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $refresh_fame$
DECLARE
  min_cohort constant integer := 10;
BEGIN
  WITH metric AS (
    SELECT c.id,
      CASE WHEN c.category='player' THEN 'player'
           WHEN c.category='woman' THEN 'woman'
           ELSE 'other' END AS fam,
      CASE WHEN c.category NOT IN ('player','woman')
                 OR c.pageviews_status IN ('complete','no_data')
           THEN GREATEST(COALESCE(c.pageviews,0),COALESCE(pv.mx,0))
           ELSE 0 END AS v_max,
      CASE WHEN c.category NOT IN ('player','woman')
                 OR c.pageviews_status IN ('complete','no_data')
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
      SELECT s.lang,max(s.views) AS mx
      FROM (
        SELECT w.lang,e.v::bigint AS views
        FROM jsonb_each_text(COALESCE(c.pageviews_i18n,'{}'::jsonb)) AS e(k,v)
        JOIN public.country_wiki_lang w ON w.lang=e.k AND w.country_code=c.country
        UNION ALL
        SELECT 'ru',COALESCE(c.pageviews,0)
        WHERE COALESCE(c.pageviews,0)>0
          AND EXISTS (SELECT 1 FROM public.country_wiki_lang w
                      WHERE w.country_code=c.country AND w.lang='ru')
      ) s
      WHERE c.category NOT IN ('player','woman')
         OR c.pageviews_status IN ('scoped','complete','no_data')
      GROUP BY s.lang ORDER BY 2 DESC LIMIT 1
    ) hm ON true
    WHERE c.active
  ), cohort AS (
    SELECT fam,home_lang,count(*) AS n
    FROM metric WHERE v_home>0 GROUP BY fam,home_lang
  ), ranked AS (
    SELECT m.id,
      CASE WHEN m.v_max=0 THEN NULL ELSE
        round(100*percent_rank() OVER (PARTITION BY m.fam,(m.v_max>0) ORDER BY m.v_max))::smallint
      END AS fame,
      CASE WHEN m.v_world=0 THEN NULL ELSE
        round(100*percent_rank() OVER (PARTITION BY m.fam,(m.v_world>0) ORDER BY m.v_world))::smallint
      END AS fame_world,
      CASE WHEN m.v_home=0 OR co.n IS NULL OR co.n<min_cohort THEN NULL ELSE
        round(100*percent_rank() OVER (PARTITION BY m.fam,m.home_lang,(m.v_home>0) ORDER BY m.v_home))::smallint
      END AS fame_home
    FROM metric m
    LEFT JOIN cohort co ON co.fam=m.fam AND co.home_lang=m.home_lang
  )
  UPDATE public.cards c
     SET fame=CASE
           WHEN c.category NOT IN ('player','woman') OR c.pageviews_status IN ('complete','no_data') THEN r.fame
           ELSE c.fame END,
         fame_world=CASE
           WHEN c.category NOT IN ('player','woman') OR c.pageviews_status IN ('complete','no_data') THEN r.fame_world
           ELSE c.fame_world END,
         fame_home=CASE
           WHEN c.category NOT IN ('player','woman') OR c.pageviews_status IN ('scoped','complete','no_data') THEN r.fame_home
           ELSE c.fame_home END
    FROM ranked r
   WHERE r.id=c.id
     AND (
       ((c.category NOT IN ('player','woman') OR c.pageviews_status IN ('complete','no_data'))
         AND (c.fame IS DISTINCT FROM r.fame OR c.fame_world IS DISTINCT FROM r.fame_world))
       OR
       ((c.category NOT IN ('player','woman') OR c.pageviews_status IN ('scoped','complete','no_data'))
         AND c.fame_home IS DISTINCT FROM r.fame_home)
     );

  UPDATE public.cards
     SET fame=NULL,fame_world=NULL,fame_home=NULL
   WHERE NOT active AND (fame IS NOT NULL OR fame_world IS NOT NULL OR fame_home IS NOT NULL);

  UPDATE public.cards c
     SET tier=public.card_tier_for_signals(
       c.category,c.fame,c.market_value_eur,c.market_value_at,c.born_on,c.facts,c.pageviews_status,c.tier
     )
   WHERE c.tier IS DISTINCT FROM public.card_tier_for_signals(
       c.category,c.fame,c.market_value_eur,c.market_value_at,c.born_on,c.facts,c.pageviews_status,c.tier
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
    SELECT CASE WHEN c.category='player' THEN 'player'
                WHEN c.category='woman' THEN 'woman'
                ELSE 'other' END,
           count(*),count(*) FILTER (WHERE c.fame IS NULL),
           count(*) FILTER (WHERE c.fame_home IS NULL),
           count(*) FILTER (WHERE c.fame_world IS NULL)
    FROM public.cards c WHERE c.active GROUP BY 1;
END;
$refresh_fame$;

COMMENT ON FUNCTION public.refresh_card_fame()
  IS 'Global/world Fame requires a completed all-language pageview pass; scoped home-language evidence feeds fame_home only.';

REVOKE ALL ON FUNCTION public.refresh_card_fame() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.refresh_card_fame() TO service_role;

NOTIFY pgrst, 'reload schema';
