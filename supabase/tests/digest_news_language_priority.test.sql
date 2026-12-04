-- Verify that digest_news prefers the requested language even when
-- English headlines have a higher source-loudness score.
--
-- The fixture deliberately gives the English story five independent sources
-- and the Russian story one source. The old global loudness-first order put
-- English first; the fixed order must put Russian first.
--
-- All fixture rows are rolled back. Existing news rows are only read.

BEGIN;

DO $test$
DECLARE
  v_ru_position bigint;
  v_en_position bigint;
  v_ru_loudness integer;
  v_en_loudness integer;
BEGIN
  INSERT INTO public.news_items (
    lang, source, title, url, published_at, description, summary_short
  )
  VALUES
    ('ru', 'ZZTEST RU', 'ZZTEST проверка приоритета языка футбольных новостей',
     'https://example.test/football/news/ss-lang-priority-ru', now(),
     'ZZTEST описание русской новости о футболе для проверки языка выдачи.', NULL),
    ('en', 'ZZTEST EN A', 'ZZTEST football transfer priority regression headline',
     'https://example.test/football/news/ss-lang-priority-en-a', now(),
     'ZZTEST English football story fixture for loudness ranking.', NULL),
    ('en', 'ZZTEST EN B', 'ZZTEST football transfer priority regression headline',
     'https://example.test/football/news/ss-lang-priority-en-b', now(),
     'ZZTEST English football story fixture for loudness ranking.', NULL),
    ('en', 'ZZTEST EN C', 'ZZTEST football transfer priority regression headline',
     'https://example.test/football/news/ss-lang-priority-en-c', now(),
     'ZZTEST English football story fixture for loudness ranking.', NULL),
    ('en', 'ZZTEST EN D', 'ZZTEST football transfer priority regression headline',
     'https://example.test/football/news/ss-lang-priority-en-d', now(),
     'ZZTEST English football story fixture for loudness ranking.', NULL),
    ('en', 'ZZTEST EN E', 'ZZTEST football transfer priority regression headline',
     'https://example.test/football/news/ss-lang-priority-en-e', now(),
     'ZZTEST English football story fixture for loudness ranking.', NULL);

  SELECT ordinal, loudness
    INTO v_ru_position, v_ru_loudness
    FROM public.digest_news('ru', 60, 1)
         WITH ORDINALITY AS result(
           title, url, source, lang, published_at, image_url,
           loudness, summary_short, lead_text, ordinal
         )
   WHERE url = 'https://example.test/football/news/ss-lang-priority-ru';

  SELECT ordinal, loudness
    INTO v_en_position, v_en_loudness
    FROM public.digest_news('ru', 60, 1)
         WITH ORDINALITY AS result(
           title, url, source, lang, published_at, image_url,
           loudness, summary_short, lead_text, ordinal
         )
   WHERE url = 'https://example.test/football/news/ss-lang-priority-en-a';

  ASSERT v_ru_position IS NOT NULL,
    'Russian fixture missing from digest_news result';
  ASSERT v_en_position IS NOT NULL,
    'English fallback fixture missing from digest_news result';
  ASSERT v_en_loudness > v_ru_loudness,
    format('fixture must make English louder than Russian (en=%s, ru=%s)',
           v_en_loudness, v_ru_loudness);
  ASSERT v_ru_position < v_en_position,
    format('requested language must sort first (ru=%s, en=%s)',
           v_ru_position, v_en_position);
END
$test$;

SELECT 'digest_news_language_priority: all assertions passed' AS result;

ROLLBACK;
