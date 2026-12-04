\set ON_ERROR_STOP on
create role anon nologin;
create role authenticated nologin;
create role service_role nologin;

create table public.espn_league_slug (
  sport_key text primary key,
  espn_slug text not null,
  espn_name text not null,
  checked_at date not null default current_date
);
insert into public.espn_league_slug(sport_key,espn_slug,espn_name) values
 ('soccer_epl','eng.1','English Premier League'),
 ('soccer_usa_mls','usa.1','MLS');

create table public.football_club (
  club_key text primary key,
  name text not null,
  name_en text,
  country text
);
insert into public.football_club values ('club-1','Клуб 1','Club 1','England');

create table public.cards (
  id uuid primary key,
  name text not null,
  name_en text,
  photo_url text,
  category text not null,
  active boolean not null default true,
  country text,
  position_ru text,
  tags text[],
  fame smallint
);

create table public.player_season_stat (
  tm_player_id text not null,
  season_id smallint not null,
  competition_id text not null,
  club_id text not null,
  card_id uuid references public.cards(id),
  apps smallint not null,
  minutes integer not null,
  goals smallint not null,
  assists smallint not null
);
