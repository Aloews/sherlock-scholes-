-- Build Sports.ru ↔ ESPN aliases after aggregating raw name pairs.
-- Keeps matching semantics while reducing expensive transliteration from every
-- player-level observation to the small set of distinct raw name pairs.
BEGIN;

CREATE OR REPLACE FUNCTION public.build_club_aliases()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_count integer;
begin
  delete from club_alias;

  insert into club_alias (alias_key, scope, club_key, source)
  select alias_key, scope, club_key, 'seed' from club_alias_seed
  on conflict (alias_key, scope) do nothing;

  insert into club_alias (alias_key, scope, club_key, source)
  select k, '', ck, 'card'
    from (
      select club_norm_key(c.name) as k, club_norm_key(coalesce(c.name_en, c.name)) as ck
        from cards c where c.category='club' and c.active and c.name is not null
      union
      select club_norm_key(c.name_en), club_norm_key(c.name_en)
        from cards c where c.category='club' and c.active and c.name_en is not null
    ) s
   where k is not null and ck is not null
  on conflict (alias_key, scope) do nothing;

  insert into club_alias (alias_key, scope, club_key, source)
  select bare, '', min(ck), 'card_bare'
    from (
      select club_norm_key(btrim(regexp_replace(c.name, '\s*\(.*\)\s*$', ''))) as bare,
             club_norm_key(coalesce(c.name_en, c.name))                       as ck
        from cards c
       where c.category='club' and c.active and c.name ~ '\('
    ) s
   where bare is not null and ck is not null
   group by bare
  having count(distinct ck) = 1
  on conflict (alias_key, scope) do nothing;

  -- Aggregate raw names before transliteration. The same source pair is
  -- repeated once per player; normalizing every one of ~98k rows caused the
  -- planner to invoke club_norm_key in the full ESPN scan. Grouping by raw
  -- names reduces normalization to the small set of distinct aliases while
  -- preserving the exact (normalized ru, scope, normalized en) counts.
  INSERT INTO club_alias (alias_key, scope, club_key, source)
  SELECT k, scope, ck, 'same_match'
    FROM (
      WITH pairs AS MATERIALIZED (
        SELECT coalesce(tournament_scope(r.tournament), '') AS scope,
               t.ru, t.en
          FROM player_match_stats r
          JOIN player_match_stats e
            ON e.card_id = r.card_id
           AND e.match_date = r.match_date
           AND e.source = 'espn'
          CROSS JOIN LATERAL (
            VALUES (r.home_team, e.home_team),
                   (r.away_team, e.away_team)
          ) AS t(ru, en)
         WHERE r.source = 'sports.ru'
           AND NOT r.disputed
           AND NOT e.disputed
           AND t.ru ~ '[А-Яа-яЁё]'
           AND t.en !~ '[А-Яа-яЁё]'
      ),
      raw_counts AS MATERIALIZED (
        SELECT scope, ru, en, count(*) AS seen
          FROM pairs
         GROUP BY scope, ru, en
      )
      SELECT club_norm_key(ru) AS k,
             scope,
             club_norm_key(en) AS ck,
             sum(seen) AS seen
        FROM raw_counts
       GROUP BY 1, 2, 3
    ) s
   WHERE k IS NOT NULL
     AND ck IS NOT NULL
     AND k <> ck
     AND seen >= 2
  ON CONFLICT (alias_key, scope) DO NOTHING;

  insert into club_alias (alias_key, scope, club_key, source)
  select k, scope, ck, 'player_overlap'
    from (
      select club_norm_key(m.team) as k,
             coalesce(m.scope, '') as scope,
             cc.club_key           as ck,
             count(distinct m.card_id) as agree
        from (
          select distinct on (x.card_id) x.card_id, x.team, x.scope
            from (
              select d.card_id, t.team, tournament_scope(d.tournament) as scope,
                     count(*) as n
                from player_match_days d
                cross join lateral (values (d.home_team), (d.away_team)) as t(team)
               where d.match_date >= current_date - 400
               group by d.card_id, t.team, tournament_scope(d.tournament)
            ) x
           order by x.card_id, x.n desc, x.team
        ) m
        join card_current_club cc on cc.card_id = m.card_id
       where m.team ~ '[А-Яа-яЁё]' and cc.club_key is not null
       group by 1, 2, 3
    ) s
   where k is not null and ck is not null and k <> ck and agree >= 2
  on conflict (alias_key, scope) do nothing;

  -- ⚠️ ДВА ШАГА, КОТОРЫЕ И ДЕЛАЮТ РУЧНОЕ СООТВЕТСТВИЕ ГЛАВНЫМ.
  --
  -- Без них seed проигрывал: резолвер сначала смотрит псевдоним В ПРЕДЕЛАХ
  -- СТРАНЫ, а seed стоял без страны. Замер: «Болонья» в Италии уезжала в
  -- bologna, а вне Италии — в bologna 1909, и у клуба выходило два
  -- справочника. Ровно то же у Лиона, Марселя, Атлетика и Крузейро.
  --
  -- 1. Человек сказал «это название значит вот этот клуб» — значит во ВСЕХ
  --    странах. Выведенные строки с тем же ключом убираются.
  delete from club_alias a
   where a.source <> 'seed'
     and exists (select 1 from club_alias_seed s
                  where s.alias_key = a.alias_key and s.scope = ''
                    and s.club_key <> a.club_key);

  -- 2. И то же самое значит СЛИЯНИЕ КЛЮЧЕЙ: если seed говорит «athletic — это
  --    athletic bilbao», то любой псевдоним, ведущий на athletic, ведёт на
  --    athletic bilbao. Без этого пришлось бы вписывать в seed оба алфавита
  --    каждого клуба руками, и «Атлетик» всё равно остался бы расколотым:
  --    его русский ключ atletik в seed не назван.
  update club_alias a
     set club_key = s.club_key
    from club_alias_seed s
   where s.scope = '' and a.club_key = s.alias_key and a.club_key <> s.club_key;

  select count(*) into v_count from club_alias;
  return v_count;
end;
$function$
;

COMMIT;
