#!/usr/bin/env python3
"""Refresh provider-authored soccer standings into validated Supabase snapshots.

The endpoint is ESPN's v2 standings API (not the v2/site scoreboard API).
Missing statistics are errors, never silently coerced to zero.
"""
from __future__ import annotations

import argparse
import json
import os
from datetime import datetime, timezone
import re
import sys
from urllib.parse import urlparse

import requests

ESPN_STANDINGS = "https://site.api.espn.com/apis/v2/sports/soccer/{slug}/standings"
PRODUCTION_HOST = "konoavrduynecxblqfvq.supabase.co"
CRITICAL_LEAGUES = {
    "soccer_epl", "soccer_spain_la_liga", "soccer_italy_serie_a",
    "soccer_germany_bundesliga", "soccer_france_ligue_one",
    "soccer_netherlands_eredivisie", "soccer_russia_premier_league",
}
STAT_ALIASES = {
    "place": {"rank", "position", "playoffseed"},
    "played": {"gamesplayed", "played", "matchesplayed", "gp"},
    "wins": {"wins", "won", "w"},
    "draws": {"ties", "draws", "drawn", "d"},
    "losses": {"losses", "lost", "l"},
    "goals_for": {"pointsfor", "goalsfor", "goals", "gf"},
    "goals_against": {"pointsagainst", "goalsagainst", "ga"},
    "goal_diff": {"pointdifferential", "goaldifference", "goaldifferential", "gd"},
    "points": {"points", "pts"},
    "form": {"form", "recentform"},
}


class StandingsError(ValueError):
    pass


def _normalise_key(value: object) -> str:
    return re.sub(r"[^a-z0-9]", "", str(value or "").lower())


def _stat_map(entry: dict) -> dict[str, object]:
    mapped: dict[str, object] = {}
    stats = entry.get("stats")
    if not isinstance(stats, list):
        raise StandingsError("entry stats array missing")
    aliases = {alias: key for key, names in STAT_ALIASES.items() for alias in names}
    for stat in stats:
        if not isinstance(stat, dict):
            continue
        for field in ("name", "type", "abbreviation"):
            key = aliases.get(_normalise_key(stat.get(field)))
            if key and key not in mapped:
                value = stat.get("value")
                if value is None:
                    value = stat.get("displayValue")
                mapped[key] = value
    return mapped


def _integer(stats: dict[str, object], key: str, *, fallback: int | None = None) -> int:
    value = stats.get(key, fallback)
    if value is None or value == "":
        raise StandingsError(f"required ESPN stat missing: {key}")
    try:
        number = float(value)
    except (TypeError, ValueError):
        raise StandingsError(f"invalid ESPN stat {key}: {value!r}") from None
    if not number.is_integer():
        raise StandingsError(f"non-integer ESPN stat {key}: {value!r}")
    return int(number)


def _collect_group_nodes(node: object, path: tuple[str, ...] = ()) -> list[tuple[str, str, list]]:
    found: list[tuple[str, str, list]] = []
    if not isinstance(node, dict):
        return found
    standings = node.get("standings")
    if isinstance(standings, dict) and isinstance(standings.get("entries"), list):
        name = str(node.get("name") or node.get("displayName") or "Overall")
        raw_group_id = node.get("id")
        group_id = str(raw_group_id or ("overall" if not path else name))
        found.append((" / ".join(path + (group_id,)), name, standings["entries"]))
    children = node.get("children")
    if isinstance(children, list):
        for child in children:
            if isinstance(child, dict):
                child_name = str(child.get("name") or child.get("displayName") or "")
                found.extend(_collect_group_nodes(child, path + ((child_name,) if child_name else ())))
    return found


def parse_standings(payload: object, *, expected_teams: int | None = None) -> dict:
    if not isinstance(payload, dict):
        raise StandingsError("ESPN standings payload is not an object")
    season = payload.get("season")
    if not isinstance(season, dict):
        raise StandingsError("ESPN season metadata missing")
    try:
        season_year = int(season.get("year"))
    except (TypeError, ValueError):
        raise StandingsError("ESPN season year missing or invalid") from None
    season_name = str(season.get("displayName") or "").strip()
    if not season_name:
        season_name = str(season_year)

    nodes = _collect_group_nodes(payload)
    if not nodes:
        # ESPN uses a root standings node for leagues with one overall table.
        root_standings = payload.get("standings")
        entries = root_standings.get("entries") if isinstance(root_standings, dict) else None
        if isinstance(entries, list):
            nodes = [("overall", "Overall", entries)]
    if not nodes:
        raise StandingsError("ESPN response contains no standings entries")

    groups = []
    all_team_ids: set[str] = set()
    for group_index, (group_key, group_name, entries) in enumerate(nodes, start=1):
        output = []
        seen_places: set[int] = set()
        for source_index, entry in enumerate(entries, start=1):
            if not isinstance(entry, dict):
                raise StandingsError("standings entry is not an object")
            team = entry.get("team")
            if not isinstance(team, dict):
                raise StandingsError("standings team identity missing")
            team_id = str(team.get("id") or "").strip()
            team_name = str(team.get("displayName") or team.get("name") or "").strip()
            if not team_id.isdigit() or not team_name:
                raise StandingsError("standings team id or name invalid")
            if team_id in all_team_ids:
                raise StandingsError(f"duplicate ESPN team id across groups: {team_id}")
            all_team_ids.add(team_id)

            stats = _stat_map(entry)
            row = {
                "place": _integer(stats, "place", fallback=source_index),
                "played": _integer(stats, "played"),
                "wins": _integer(stats, "wins"),
                "draws": _integer(stats, "draws"),
                "losses": _integer(stats, "losses"),
                "goals_for": _integer(stats, "goals_for"),
                "goals_against": _integer(stats, "goals_against"),
                "goal_diff": _integer(stats, "goal_diff"),
                "points": _integer(stats, "points"),
            }
            if row["place"] < 1 or row["place"] in seen_places:
                raise StandingsError(f"duplicate or invalid rank in group {group_name}")
            seen_places.add(row["place"])
            if row["played"] != row["wins"] + row["draws"] + row["losses"]:
                raise StandingsError(f"W-D-L mismatch for {team_name}")
            if row["goal_diff"] != row["goals_for"] - row["goals_against"]:
                raise StandingsError(f"goal difference mismatch for {team_name}")
            logos = team.get("logos")
            crest = None
            if isinstance(logos, list) and logos and isinstance(logos[0], dict):
                crest = logos[0].get("href")
            if not crest and isinstance(team.get("logo"), str):
                crest = team["logo"]
            row.update({
                "team_id": team_id,
                "team_name": team_name,
                "crest_url": crest if isinstance(crest, str) and crest.startswith("https://") else None,
                "form": "".join(ch for ch in str(stats["form"]).upper() if ch in "WDL")[:5] or None
                if stats.get("form") is not None else None,
            })
            output.append(row)
        if len(output) < 4:
            raise StandingsError(f"standings group too small: {group_name}")
        groups.append({
            "group_key": group_key or f"group-{group_index}",
            "group_name": group_name,
            "entries": output,
        })

    total_teams = len(all_team_ids)
    if total_teams < 6:
        raise StandingsError(f"standings snapshot too small: {total_teams} teams")
    if expected_teams is not None and total_teams != int(expected_teams):
        raise StandingsError(
            f"team count mismatch: expected {expected_teams}, received {total_teams}"
        )
    return {
        "season_year": season_year,
        "season_display_name": season_name,
        "groups": groups,
    }


def _headers(key: str) -> dict[str, str]:
    return {
        "apikey": key,
        "Authorization": f"Bearer {key}",
        "Content-Type": "application/json",
        "Accept": "application/json",
    }


def load_leagues(session: requests.Session, base_url: str, key: str) -> list[dict]:
    response = session.get(
        f"{base_url}/rest/v1/espn_league_slug",
        params={"select": "sport_key,espn_slug,expected_teams,standings_visible", "standings_visible": "eq.true"},
        headers=_headers(key),
        timeout=20,
    )
    response.raise_for_status()
    rows = response.json()
    if not isinstance(rows, list) or not rows:
        raise StandingsError("no enabled ESPN leagues configured in Supabase")
    return rows


def source_smoke(session: requests.Session | None = None) -> int:
    """Read-only integration check against live ESPN standings for major leagues."""
    http = session or requests.Session()
    leagues = {
        "soccer_epl": ("eng.1", 20),
        "soccer_spain_la_liga": ("esp.1", 20),
        "soccer_italy_serie_a": ("ita.1", 20),
        "soccer_germany_bundesliga": ("ger.1", 18),
        "soccer_france_ligue_one": ("fra.1", 18),
        "soccer_netherlands_eredivisie": ("ned.1", 18),
        "soccer_russia_premier_league": ("rus.1", 16),
    }
    current_year = datetime.now(timezone.utc).year
    failures: list[str] = []
    for sport_key, (slug, expected) in leagues.items():
        try:
            response = http.get(
                ESPN_STANDINGS.format(slug=slug),
                headers={"User-Agent": "SherlockScholes/1.0 (read-only standings source check)"},
                timeout=25,
            )
            response.raise_for_status()
            snapshot = parse_standings(response.json(), expected_teams=expected)
            if snapshot["season_year"] not in {current_year, current_year + 1}:
                raise StandingsError(
                    f"unexpected active season year {snapshot['season_year']} "
                    f"(expected {current_year} or {current_year + 1})"
                )
            print(
                f"ESPN OK {sport_key}: {snapshot['season_display_name']}, "
                f"{sum(len(group['entries']) for group in snapshot['groups'])} teams, "
                f"{len(snapshot['groups'])} groups"
            )
        except (requests.RequestException, StandingsError, ValueError, TypeError) as error:
            message = f"{sport_key}: {error}"
            failures.append(message)
            print(f"ESPN FAILED {message}", file=sys.stderr)
    print(f"Live ESPN source smoke: {len(leagues) - len(failures)}/{len(leagues)}")
    return 1 if failures else 0


def refresh(*, dry_run: bool = False, session: requests.Session | None = None) -> int:
    base_url = os.environ.get("SUPABASE_URL", "").rstrip("/")
    key = os.environ.get("SUPABASE_KEY", "")
    if not base_url or not key:
        print("SUPABASE_URL / SUPABASE_KEY are required", file=sys.stderr)
        return 2
    if urlparse(base_url).hostname != PRODUCTION_HOST:
        print("Refusing to write standings outside the configured production project", file=sys.stderr)
        return 2

    http = session or requests.Session()
    leagues = load_leagues(http, base_url, key)
    failures: list[str] = []
    refreshed = 0

    for league in leagues:
        sport_key = str(league.get("sport_key") or "")
        slug = str(league.get("espn_slug") or "")
        expected = league.get("expected_teams")
        try:
            if not sport_key or not slug:
                raise StandingsError("league mapping is incomplete")
            response = http.get(
                ESPN_STANDINGS.format(slug=slug),
                headers={"User-Agent": "SherlockScholes/1.0 (verified league standings)"},
                timeout=25,
            )
            response.raise_for_status()
            snapshot = parse_standings(response.json(), expected_teams=expected)
            current_year = datetime.now(timezone.utc).year
            # ESPN may label a football season by its start or end calendar
            # year (e.g. 2026/27). Both are legitimate conventions.
            if sport_key in CRITICAL_LEAGUES and snapshot["season_year"] not in {
                current_year, current_year + 1
            }:
                raise StandingsError(
                    f"stale season year for critical league: expected {current_year} or "
                    f"{current_year + 1}, received {snapshot['season_year']}"
                )
            if dry_run:
                print(f"DRY-RUN {sport_key} {snapshot['season_display_name']}: "
                      f"{sum(len(g['entries']) for g in snapshot['groups'])} teams")
            else:
                result = http.post(
                    f"{base_url}/rest/v1/rpc/apply_verified_espn_standings",
                    json={"p_sport_key": sport_key, "p_snapshot": snapshot},
                    headers=_headers(key),
                    timeout=30,
                )
                result.raise_for_status()
                print(f"UPDATED {sport_key}: {result.text[:300]}")
            refreshed += 1
        except (requests.RequestException, StandingsError, ValueError, TypeError) as error:
            message = f"{sport_key or slug}: {error}"
            failures.append(message)
            print(f"FAILED {message}", file=sys.stderr)

    failed_critical = [
        item for item in failures
        if item.split(":", 1)[0] in CRITICAL_LEAGUES
    ]
    print(f"Standings refresh: {refreshed}/{len(leagues)} leagues; {len(failures)} failures")
    if failed_critical:
        print("Critical first-division standings were not refreshed: " + "; ".join(failed_critical),
              file=sys.stderr)
        return 1
    return 0 if refreshed else 1


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dry-run", action="store_true",
                        help="Fetch and validate provider snapshots without writing to Supabase")
    parser.add_argument("--source-smoke", action="store_true",
                        help="Read-only live ESPN source validation; does not need Supabase credentials")
    args = parser.parse_args()
    if args.source_smoke:
        return source_smoke()
    return refresh(dry_run=args.dry_run)


if __name__ == "__main__":
    raise SystemExit(main())
