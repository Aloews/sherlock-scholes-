BEGIN;

INSERT INTO public.country_wiki_lang(country_code, lang)
VALUES ('PL','pl')
ON CONFLICT DO NOTHING;

DO $$
DECLARE
  v_pending uuid;
  v_complete uuid;
  v_scoped uuid;
  v_no_data uuid;
  v_valued uuid;
  v_merge uuid;
  v_replaced jsonb;
  v_world_checked timestamptz;
  v_nonplayer uuid;
  v_legacy uuid;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
     WHERE schemaname='public' AND indexname='cards_pageviews_queue_attempt_idx'
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_indexes
     WHERE schemaname='public' AND indexname='cards_pageviews_queue_world_idx'
  ) THEN
    RAISE EXCEPTION 'pageview queue indexes must match attempt/world status-specific sort orders';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_proc p
    JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='public'
      AND p.proname IN ('clear_invalid_card_wikidata_ids','merge_card_pageviews','refresh_card_fame')
      AND p.prosecdef
  ) THEN
    RAISE EXCEPTION 'pageview/Fame worker RPCs must not elevate privileges with SECURITY DEFINER';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_proc p
    JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='public'
      AND p.proname IN (
        'invalidate_card_pageviews_on_identity_change',
        'clear_invalid_card_wikidata_ids',
        'merge_card_pageviews',
        'card_has_verified_honours',
        'card_has_verified_honours_for_category',
        'card_tier_for_signals',
        'sync_card_tier_from_signals',
        'refresh_card_fame'
      )
      AND NOT COALESCE(p.proconfig @> ARRAY['search_path=pg_catalog, public'], false)
  ) THEN
    RAISE EXCEPTION 'pageview/Fame functions must pin search_path to pg_catalog, public';
  END IF;

  IF has_function_privilege('anon','public.refresh_card_fame()','EXECUTE')
     OR has_function_privilege('authenticated','public.refresh_card_fame()','EXECUTE') THEN
    RAISE EXCEPTION 'Fame refresh RPC must not be callable by anon/authenticated';
  END IF;
  IF NOT has_function_privilege('service_role','public.refresh_card_fame()','EXECUTE') THEN
    RAISE EXCEPTION 'service_role must be able to run Fame refresh';
  END IF;
  IF has_function_privilege('anon','public.merge_card_pageviews(jsonb)','EXECUTE')
     OR has_function_privilege('authenticated','public.merge_card_pageviews(jsonb)','EXECUTE')
     OR has_function_privilege('anon','public.clear_invalid_card_wikidata_ids(jsonb)','EXECUTE') THEN
    RAISE EXCEPTION 'pageview write RPCs must not be callable by public roles';
  END IF;

  SELECT id INTO v_legacy
    FROM public.cards
   WHERE name='Legacy Fame migration fixture';
  IF v_legacy IS NULL
     OR (SELECT fame FROM public.cards WHERE id=v_legacy) <> 97
     OR (SELECT pageviews_status FROM public.cards WHERE id=v_legacy) <> 'scoped'
     OR (SELECT pageviews_world_checked_at FROM public.cards WHERE id=v_legacy) IS NOT NULL
     OR (SELECT tier FROM public.cards WHERE id=v_legacy) <> 'epic' THEN
    RAISE EXCEPTION 'legacy Fame must be preserved as scoped evidence and queued for world backfill';
  END IF;

  INSERT INTO public.cards(name, category, fame, pageviews_status)
  VALUES ('Pending pageview evidence', 'player', NULL, 'pending')
  RETURNING id INTO v_pending;
  IF (SELECT tier FROM public.cards WHERE id=v_pending) <> 'unranked' THEN
    RAISE EXCEPTION 'pending player with null Fame must be unranked, not Common';
  END IF;

  INSERT INTO public.cards(name, category, fame, pageviews_status, pageviews_i18n)
  VALUES ('Scoped home-only evidence', 'player', NULL, 'scoped', '{"pl":200}'::jsonb)
  RETURNING id INTO v_scoped;
  IF (SELECT tier FROM public.cards WHERE id=v_scoped) <> 'unranked' THEN
    RAISE EXCEPTION 'home-only/scoped evidence must not be treated as a complete global Fame census';
  END IF;

  INSERT INTO public.cards(name, category, fame, pageviews_status)
  VALUES ('Completed zero-view census', 'player', NULL, 'no_data')
  RETURNING id INTO v_no_data;
  IF (SELECT tier FROM public.cards WHERE id=v_no_data) <> 'common' THEN
    RAISE EXCEPTION 'a completed no-data census is Common, not Unranked';
  END IF;

  INSERT INTO public.cards(name, category, fame, pageviews_status, market_value_eur,
                           market_value_at, born_on)
  VALUES ('Market-promoted unranked player', 'player', NULL, 'pending',
          150000000, current_date - 10, date '1998-01-01')
  RETURNING id INTO v_valued;
  IF (SELECT tier FROM public.cards WHERE id=v_valued) <> 'epic' THEN
    RAISE EXCEPTION 'current elite market value must promote an unranked player to Epic';
  END IF;
  IF (SELECT fame FROM public.cards WHERE id=v_valued) IS NOT NULL THEN
    RAISE EXCEPTION 'market value must not fabricate Fame';
  END IF;

  INSERT INTO public.cards(
    name, category, fame, pageviews_status, pageviews_i18n, pageviews,
    pageviews_checked_at, pageviews_world_checked_at
  )
  VALUES (
    'Complete view evidence', 'player', NULL, 'complete',
    '{"en":99,"ru":120}'::jsonb, 120, now(), now()
  )
  RETURNING id INTO v_complete;
  IF (SELECT tier FROM public.cards WHERE id=v_complete) <> 'unranked' THEN
    RAISE EXCEPTION 'a complete pageview snapshot must remain unranked until percentile Fame is refreshed';
  END IF;

  INSERT INTO public.cards(name, category, fame, pageviews_status, pageviews_i18n, pageviews)
  VALUES ('Legacy club views', 'club', NULL, 'pending', '{"en":400,"ru":700}'::jsonb, 700)
  RETURNING id INTO v_nonplayer;

  PERFORM * FROM public.refresh_card_fame();
  IF (SELECT fame FROM public.cards WHERE id=v_pending) IS NOT NULL THEN
    RAISE EXCEPTION 'pending rows must be excluded from global Fame';
  END IF;
  IF (SELECT fame FROM public.cards WHERE id=v_scoped) IS NOT NULL THEN
    RAISE EXCEPTION 'scoped home-only rows must be excluded from global Fame';
  END IF;
  IF (SELECT fame FROM public.cards WHERE id=v_complete) IS NULL THEN
    RAISE EXCEPTION 'completed positive pageviews must produce a global Fame value';
  END IF;
  IF (SELECT fame FROM public.cards WHERE id=v_nonplayer) IS NULL THEN
    RAISE EXCEPTION 'non-player Fame must continue to recalculate from existing stored pageviews';
  END IF;

  INSERT INTO public.cards(name, category, fame, pageviews_status, pageviews_i18n)
  VALUES ('Merge preservation', 'player', 10, 'partial', '{"old":7,"ru":1}'::jsonb)
  RETURNING id INTO v_merge;

  PERFORM * FROM public.merge_card_pageviews(jsonb_build_array(jsonb_build_object(
    'card_id', v_merge::text,
    'views', '{"ru":120,"en":50}'::jsonb,
    'status', 'partial',
    'replace', false,
    'world_complete', false,
    'reset', false
  )));
  SELECT pageviews_i18n INTO v_replaced FROM public.cards WHERE id=v_merge;
  IF v_replaced->>'old' <> '7' OR v_replaced->>'ru' <> '120'
     OR v_replaced->>'en' <> '50' THEN
    RAISE EXCEPTION 'partial collection must merge new language values without deleting old ones';
  END IF;

  -- Failed languages are removed from the cache so the next "want - have"
  -- pass retries them instead of treating a stale value as current evidence.
  PERFORM * FROM public.merge_card_pageviews(jsonb_build_array(jsonb_build_object(
    'card_id', v_merge::text,
    'views', '{"ru":130}'::jsonb,
    'remove_languages', jsonb_build_array('en'),
    'status', 'partial',
    'replace', false,
    'reset', false
  )));
  SELECT pageviews_i18n INTO v_replaced FROM public.cards WHERE id=v_merge;
  IF v_replaced ? 'en' OR v_replaced->>'ru' <> '130' OR v_replaced->>'old' <> '7' THEN
    RAISE EXCEPTION 'failed language must be removed, successful languages and unrelated cache preserved';
  END IF;
  IF (SELECT pageviews FROM public.cards WHERE id=v_merge) <> 130 THEN
    RAISE EXCEPTION 'Russian pageviews must follow the verified ru sitelink value';
  END IF;

  PERFORM * FROM public.merge_card_pageviews(jsonb_build_array(jsonb_build_object(
    'card_id', v_merge::text,
    'views', '{"ru":20,"en":5}'::jsonb,
    'status', 'complete',
    'replace', true,
    'world_complete', true,
    'reset', false
  )));
  SELECT pageviews_i18n INTO v_replaced FROM public.cards WHERE id=v_merge;
  IF v_replaced <> '{"ru":20,"en":5}'::jsonb THEN
    RAISE EXCEPTION 'complete world refresh must replace stale language keys';
  END IF;
  IF (SELECT pageviews FROM public.cards WHERE id=v_merge) <> 20
     OR (SELECT pageviews_status FROM public.cards WHERE id=v_merge) <> 'complete'
     OR (SELECT pageviews_checked_at FROM public.cards WHERE id=v_merge) IS NULL
     OR (SELECT pageviews_world_checked_at FROM public.cards WHERE id=v_merge) IS NULL THEN
    RAISE EXCEPTION 'complete collection must persist its Russian value, status, and checkpoint';
  END IF;

  SELECT pageviews_world_checked_at INTO v_world_checked
    FROM public.cards WHERE id=v_merge;
  -- A home-only check on a globally complete card may update attempt time but
  -- must not claim a new full-world snapshot or postpone the global refresh.
  PERFORM * FROM public.merge_card_pageviews(jsonb_build_array(jsonb_build_object(
    'card_id', v_merge::text,
    'views', '{"pl":33}'::jsonb,
    'status', 'scoped',
    'replace', false,
    'world_complete', false,
    'reset', false
  )));
  IF (SELECT pageviews_world_checked_at FROM public.cards WHERE id=v_merge)
       IS DISTINCT FROM v_world_checked THEN
    RAISE EXCEPTION 'home-only update must not extend global snapshot refresh deadline';
  END IF;

  UPDATE public.cards SET wikidata_qid='Q123456' WHERE id=v_merge;
  IF (SELECT pageviews_i18n FROM public.cards WHERE id=v_merge) IS NOT NULL
     OR (SELECT pageviews FROM public.cards WHERE id=v_merge) IS NOT NULL
     OR (SELECT pageviews_status FROM public.cards WHERE id=v_merge) <> 'pending'
     OR (SELECT fame FROM public.cards WHERE id=v_merge) IS NOT NULL
     OR (SELECT pageviews_world_checked_at FROM public.cards WHERE id=v_merge) IS NOT NULL THEN
    RAISE EXCEPTION 'identity change must invalidate the old identity pageviews and Fame';
  END IF;
  IF (SELECT tier FROM public.cards WHERE id=v_merge) <> 'unranked' THEN
    RAISE EXCEPTION 'identity change must move the card back to Unranked';
  END IF;

  -- A delayed worker that queried Q123 must not clear or checkpoint a card
  -- after another process has already relinked it to Q999.
  UPDATE public.cards SET wikidata_qid='Q999' WHERE id=v_merge;
  PERFORM * FROM public.merge_card_pageviews(jsonb_build_array(jsonb_build_object(
    'card_id', v_merge::text,
    'expected_qid', 'Q123',
    'views', '{}'::jsonb,
    'status', 'unresolved',
    'replace', true,
    'reset', true
  )));
  IF (SELECT wikidata_qid FROM public.cards WHERE id=v_merge) <> 'Q999'
     OR (SELECT pageviews_status FROM public.cards WHERE id=v_merge) <> 'pending'
     OR (SELECT pageviews_checked_at FROM public.cards WHERE id=v_merge) IS NOT NULL THEN
    RAISE EXCEPTION 'stale QID batch must not overwrite pageviews after an identity change';
  END IF;

  PERFORM * FROM public.merge_card_pageviews(jsonb_build_array(jsonb_build_object(
    'card_id', v_merge::text,
    'expected_qid', 'Q999',
    'views', '{}'::jsonb,
    'status', 'unresolved',
    'replace', true,
    'reset', true
  )));
  IF (SELECT pageviews_i18n FROM public.cards WHERE id=v_merge) <> '{}'::jsonb
     OR (SELECT pageviews_status FROM public.cards WHERE id=v_merge) <> 'unresolved'
     OR (SELECT pageviews_checked_at FROM public.cards WHERE id=v_merge) IS NULL
     OR (SELECT tier FROM public.cards WHERE id=v_merge) <> 'unranked' THEN
    RAISE EXCEPTION 'unresolved QID must clear stale data, checkpoint the attempt, and remain Unranked';
  END IF;

  UPDATE public.cards SET country='PL' WHERE id=v_complete;
  IF (SELECT pageviews_status FROM public.cards WHERE id=v_complete) <> 'complete'
     OR (SELECT pageviews_checked_at FROM public.cards WHERE id=v_complete) IS NOT NULL
     OR (SELECT fame_home FROM public.cards WHERE id=v_complete) IS NOT NULL
     OR (SELECT pageviews_world_checked_at FROM public.cards WHERE id=v_complete) IS NULL THEN
    RAISE EXCEPTION 'country change must invalidate only the home-language checkpoint';
  END IF;
  IF (SELECT pageviews_i18n FROM public.cards WHERE id=v_complete) IS NULL THEN
    RAISE EXCEPTION 'country change must preserve collected global language data';
  END IF;
END $$;

ROLLBACK;
DELETE FROM public.cards WHERE name='Legacy Fame migration fixture';
