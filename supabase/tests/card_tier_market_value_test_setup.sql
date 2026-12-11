do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role; end if;
end $$;

create schema if not exists public;
create table public.cards (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  category text not null,
  active boolean not null default true,
  tier text not null default 'common',
  fame smallint,
  market_value_eur bigint,
  market_value_at date,
  born_on date,
  facts jsonb not null default '{}'::jsonb,
  pageviews bigint,
  pageviews_i18n jsonb,
  pageviews_checked_at timestamptz,
  pageviews_status text not null default 'pending',
  fame_home smallint,
  fame_world smallint,
  wikidata_qid text,
  country text,
  tags text[] not null default '{}'
);
create table if not exists public.country_wiki_lang (
  country_code text not null,
  lang text not null,
  primary key (country_code, lang)
);
create or replace function public.fame_tier(p_fame smallint)
returns text language sql immutable as $$
  select case
    when p_fame is null then 'common'
    when p_fame >= 99 then 'legendary'
    when p_fame >= 95 then 'epic'
    when p_fame >= 75 then 'rare'
    else 'common'
  end;
$$;


-- Seed a legacy Fame row before the new migration so the backfill itself is
-- regression-tested, not only the new-card defaults.
INSERT INTO public.cards(name, category, fame, pageviews, pageviews_i18n)
VALUES (
  'Legacy Fame migration fixture',
  'player',
  97,
  250,
  '{"en":1200,"ru":250}'::jsonb
);
