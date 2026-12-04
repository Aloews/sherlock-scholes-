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
  country text,
  kind text not null default 'club'
);
insert into public.football_club values ('club-1','Клуб 1','Canonical Club One','Англия','club');

create table public.club_name_seen (
  team text not null,
  scope text not null default '',
  seen integer not null default 1,
  national_only boolean not null default false,
  first_seen date,
  last_seen date,
  club_key text
);
insert into public.club_name_seen(team,scope,seen,national_only,club_key)
values ('Club 1','Англия',100,false,'club-1');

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

create table public.tm_club (
  id text primary key,
  name text,
  country_id integer,
  is_national_team boolean not null default false
);
create table public.tm_competition (
  id text primary key,
  name text,
  short_name text,
  country_id integer,
  type_id integer,
  logo_url text,
  updated_at timestamptz not null default now()
);
insert into public.tm_club(id,name,is_national_team) values
 ('a','Club A',false),('b','Club B',false),('c','Club C',false),
 ('d','Club D',false),('e','Club E',false),('national-u17','France U17',true);
insert into public.tm_competition(id,name,type_id) values
 ('FR1','French Ligue 1',1),('YTH','Youth competition',7);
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
