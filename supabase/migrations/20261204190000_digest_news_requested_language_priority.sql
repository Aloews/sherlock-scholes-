-- Prefer the reader's selected language before falling back to English.
--
-- The previous order ranked every language together by source loudness first.
-- As a result, digest_news('ru', ...) could put English headlines ahead of
-- Russian headlines even when dozens of Russian articles were available.
-- Keep the existing cross-language loudness calculation, but partition the
-- final ordering by requested language before applying loudness and recency.
--
-- The return shape, source filtering, story clustering and bounded time window
-- are unchanged. English remains a fallback when a localized feed is sparse.
--
-- Regression: supabase/tests/digest_news_language_priority.test.sql

CREATE OR REPLACE FUNCTION public.digest_news(
  p_lang text DEFAULT 'en',
  p_limit integer DEFAULT 30,
  p_hours integer DEFAULT 24
)
RETURNS TABLE (
  title text,
  url text,
  source text,
  lang text,
  published_at timestamptz,
  image_url text,
  loudness integer,
  summary_short text,
  lead_text text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $function$
  WITH settings AS MATERIALIZED (
    SELECT coalesce(nullif(lower(btrim(p_lang)), ''), 'en') AS requested_lang
  ),
  fresh AS (
    SELECT n.id, n.title, n.url, n.source, n.lang, n.published_at, n.image_url,
           n.summary_short, n.description, digest_tokens(n.title) AS toks
      FROM public.news_items n
      CROSS JOIN settings s
     WHERE n.published_at > now() - make_interval(hours => greatest(1, least(coalesce(p_hours, 24), 336)))
       AND n.lang IN (s.requested_lang, 'en')
       AND NOT public.non_football_url(n.url)
  ),
  tok AS (
    SELECT DISTINCT f.id, t
      FROM fresh f, unnest(f.toks) t
  ),
  pairs AS (
    SELECT a.id AS aid, b.id AS bid
      FROM tok a
      JOIN tok b ON a.t = b.t
     GROUP BY a.id, b.id
    HAVING count(*) >= 3
  ),
  loud AS (
    SELECT p.aid, count(DISTINCT fb.source)::integer AS loudness
      FROM pairs p
      JOIN fresh fb ON fb.id = p.bid
     GROUP BY p.aid
  )
  SELECT f.title, f.url, f.source, f.lang, f.published_at, f.image_url,
         coalesce(l.loudness, 0),
         nullif(f.summary_short, ''),
         coalesce(nullif(f.summary_short, ''), public.news_lead(f.description))
    FROM fresh f
    CROSS JOIN settings s
    LEFT JOIN loud l ON l.aid = f.id
   ORDER BY (f.lang <> s.requested_lang) ASC,
            coalesce(l.loudness, 0) DESC,
            f.published_at DESC
   LIMIT greatest(1, least(coalesce(p_limit, 30), 60));
$function$;

REVOKE ALL ON FUNCTION public.digest_news(text, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.digest_news(text, integer, integer)
  TO anon, authenticated, service_role;

COMMENT ON FUNCTION public.digest_news(text, integer, integer) IS
  'Reader-language headlines first; English is a fallback. Within each language '
  'group, rank by shared-source loudness then publication time.';
