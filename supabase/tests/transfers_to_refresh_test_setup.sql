create role anon nologin;
create role authenticated nologin;
create role service_role nologin;

create table public.cards (
  id uuid primary key,
  name_en text,
  category text not null,
  active boolean not null default true,
  transfermarkt_id text,
  market_value_eur bigint
);

create table public.player_transfer (
  tm_player_id text not null,
  fetched_at timestamptz not null
);

create table public.football_club (
  club_key text primary key,
  name text not null,
  name_en text,
  transfermarkt_id text,
  crest_url text,
  kind text not null default 'club'
);

create table public.club_roster (
  club_key text not null,
  tm_player_id text not null,
  name text not null,
  market_value_eur bigint,
  card_id uuid,
  fetched_at timestamptz not null default now(),
  primary key (club_key,tm_player_id)
);

insert into public.cards (id, name_en, category, active, transfermarkt_id, market_value_eur) values
  ('10000000-0000-0000-0000-000000000001', 'New player', 'player', true, 'tm-new', 5000000),
  ('10000000-0000-0000-0000-000000000002', 'Stale player', 'player', true, 'tm-stale', 4000000),
  ('10000000-0000-0000-0000-000000000003', 'Fresh player', 'player', true, 'tm-fresh', 3000000),
  ('10000000-0000-0000-0000-000000000004', 'Low value player', 'player', true, 'tm-low', 100000),
  ('10000000-0000-0000-0000-000000000005', 'Blocked player', 'player', true, 'tm-blocked', 2500000);

insert into public.player_transfer (tm_player_id, fetched_at) values
  ('tm-stale', now() - interval '120 days'),
  ('tm-fresh', now() - interval '10 days');

insert into public.football_club(club_key,name,name_en,transfermarkt_id,kind) values
 ('mapped-stale','Mapped stale club','Mapped stale club','100','club'),
 ('mapped-new','Mapped new club','Mapped new club','101','club'),
 ('unmapped-new','Unmapped new club','Unmapped new club',null,'club');

insert into public.club_roster(club_key,tm_player_id,name,market_value_eur,fetched_at)
values ('mapped-stale','old-player','Old player',1000000,now()-interval '10 days');
