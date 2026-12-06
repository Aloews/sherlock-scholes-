-- Track collection completeness separately from fame. Fame is derived only
-- from verified page-view evidence; missing evidence is NOT Common.
ALTER TABLE public.cards
  ADD COLUMN IF NOT EXISTS pageviews_checked_at timestamptz,
  ADD COLUMN IF NOT EXISTS pageviews_status text NOT NULL DEFAULT 'pending';

ALTER TABLE public.cards
  DROP CONSTRAINT IF EXISTS cards_pageviews_status_check;
ALTER TABLE public.cards
  ADD CONSTRAINT cards_pageviews_status_check
  CHECK (pageviews_status IN ('pending', 'partial', 'scoped', 'unresolved', 'complete', 'no_data'));

COMMENT ON COLUMN public.cards.pageviews_checked_at IS
  'Last successful/attempted Wikimedia pageviews collection for the current card identity.';
COMMENT ON COLUMN public.cards.pageviews_status IS
  'Collection state: pending/partial/unresolved are not yet eligible for a Common tier; complete/no_data mean the all-language pass finished.';

CREATE INDEX IF NOT EXISTS cards_pageviews_queue_idx
  ON public.cards (fame ASC NULLS FIRST, pageviews_checked_at ASC NULLS FIRST, id)
  WHERE active AND category = 'player';

-- Identity changes invalidate page-view evidence. Country changes only require
-- a fresh home-language pass; name/QID/category changes invalidate all evidence.
CREATE OR REPLACE FUNCTION public.invalidate_card_pageviews_on_identity_change()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.name IS DISTINCT FROM OLD.name
     OR NEW.wikidata_qid IS DISTINCT FROM OLD.wikidata_qid
     OR NEW.category IS DISTINCT FROM OLD.category THEN
    NEW.pageviews := NULL;
    NEW.pageviews_i18n := NULL;
    NEW.pageviews_checked_at := NULL;
    NEW.pageviews_status := 'pending';
    NEW.fame := NULL;
    NEW.fame_home := NULL;
    NEW.fame_world := NULL;
  ELSIF NEW.country IS DISTINCT FROM OLD.country THEN
    NEW.pageviews_checked_at := NULL;
    NEW.pageviews_status := 'pending';
    NEW.fame_home := NULL;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS cards_invalidate_pageviews_on_identity_change ON public.cards;
CREATE TRIGGER cards_invalidate_pageviews_on_identity_change
BEFORE UPDATE OF name, wikidata_qid, category, country ON public.cards
FOR EACH ROW EXECUTE FUNCTION public.invalidate_card_pageviews_on_identity_change();

-- One merge endpoint supports both collection modes:
--   partial  = merge a home-language subset without destroying other languages;
--   complete = replace with the fully refreshed set of current Wikidata sitelinks;
--   unresolved = clear data tied to an identity that failed the P31=Q5 guard.
CREATE OR REPLACE FUNCTION public.merge_card_pageviews(p_rows jsonb)
RETURNS TABLE(written integer, seen integer)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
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
      COALESCE((r->>'reset')::boolean, false) AS reset_views
    FROM jsonb_array_elements(COALESCE(p_rows, '[]'::jsonb)) r
    WHERE (r->>'card_id') IS NOT NULL
  ),
  upd AS (
    UPDATE public.cards c
       SET pageviews_i18n = CASE
             WHEN s.replace_views OR s.reset_views THEN s.views
             ELSE COALESCE(c.pageviews_i18n, '{}'::jsonb) || s.views
           END,
           pageviews_checked_at = now(),
           pageviews_status = s.status,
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

-- The status is an explicit part of the rarity decision. Fame remains a
-- recognition percentile; Transfermarkt value is an independent current signal.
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
AS $$
DECLARE
  v_base text;
  v_value_tier text := 'common';
  v_age integer;
  v_has_honours boolean := public.card_has_verified_honours(p_facts);
BEGIN
  IF p_existing_tier = 'icon' THEN
    RETURN 'icon';
  END IF;

  v_base := CASE
    WHEN p_fame >= 99 AND v_has_honours THEN 'legendary'
    WHEN p_fame >= 75 THEN 'rare'
    WHEN p_category = 'player'
      AND p_fame IS NULL
      AND COALESCE(p_pageviews_status, 'pending') IN ('pending','partial','scoped','unresolved')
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
  ELSIF v_value_tier = 'epic' THEN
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
                 category, facts, pageviews_status, name, wikidata_qid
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

NOTIFY pgrst, 'reload schema';
