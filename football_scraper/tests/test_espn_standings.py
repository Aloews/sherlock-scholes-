#!/usr/bin/env python3
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from espn_standings import StandingsError, parse_standings


def entry(team_id: int, rank: int, *, omit: str | None = None) -> dict:
    stats = [
        {"name": "wins", "value": 3},
        {"name": "goalsAgainst", "value": 5},
        {"name": "gamesPlayed", "value": 6},
        {"name": "ties", "value": 1},
        {"name": "points", "value": 10},
        {"name": "pointDifferential", "value": 3},
        {"name": "losses", "value": 2},
        {"name": "pointsFor", "value": 8},
        {"name": "rank", "value": rank},
        {"name": "form", "displayValue": "WDLWW"},
    ]
    if omit:
        stats = [row for row in stats if row["name"] != omit]
    return {
        "team": {
            "id": str(team_id),
            "displayName": f"Club {team_id}",
            "logos": [{"href": f"https://a.espncdn.com/i/{team_id}.png"}],
        },
        "stats": stats,
    }


def payload() -> dict:
    return {
        "season": {"year": 2026, "displayName": "2026"},
        "children": [
            {
                "id": "east",
                "name": "Eastern Conference",
                "standings": {"entries": [entry(i, i) for i in range(1, 5)]},
            },
            {
                "id": "west",
                "name": "Western Conference",
                "standings": {"entries": [entry(i, i - 4) for i in range(5, 9)]},
            },
        ],
    }


class ESPNStandingsTests(unittest.TestCase):
    def test_extracts_provider_ordered_stats_and_preserves_groups(self):
        result = parse_standings(payload(), expected_teams=8)
        self.assertEqual(result["season_year"], 2026)
        self.assertEqual(len(result["groups"]), 2)
        self.assertEqual(result["groups"][0]["group_name"], "Eastern Conference")
        first = result["groups"][0]["entries"][0]
        self.assertEqual(first["place"], 1)
        self.assertEqual(first["played"], 6)
        self.assertEqual(first["wins"], 3)
        self.assertEqual(first["draws"], 1)
        self.assertEqual(first["losses"], 2)
        self.assertEqual(first["goals_for"], 8)
        self.assertEqual(first["goals_against"], 5)
        self.assertEqual(first["goal_diff"], 3)
        self.assertEqual(first["points"], 10)
        self.assertEqual(first["form"], "WDLWW")
        self.assertTrue(first["crest_url"].startswith("https://"))

    def test_stat_array_order_does_not_change_interpretation(self):
        source = payload()
        entries = source["children"][0]["standings"]["entries"]
        entries[0]["stats"].reverse()
        result = parse_standings(source)
        self.assertEqual(result["groups"][0]["entries"][0]["points"], 10)
        self.assertEqual(result["groups"][0]["entries"][0]["goals_for"], 8)

    def test_missing_stat_is_not_converted_to_zero(self):
        source = payload()
        source["children"][0]["standings"]["entries"][0] = entry(1, 1, omit="goalsAgainst")
        with self.assertRaisesRegex(StandingsError, "goals_against"):
            parse_standings(source)

    def test_mismatch_in_known_team_count_is_rejected(self):
        with self.assertRaisesRegex(StandingsError, "team count mismatch"):
            parse_standings(payload(), expected_teams=20)

    def test_duplicate_team_across_groups_is_rejected(self):
        source = payload()
        source["children"][1]["standings"]["entries"][0] = entry(1, 1)
        with self.assertRaisesRegex(StandingsError, "duplicate ESPN team id"):
            parse_standings(source)

    def test_root_overall_standings_are_supported(self):
        source = {
            "season": {"year": 2026, "displayName": "2026"},
            "standings": {"entries": [entry(i, i) for i in range(1, 7)]},
        }
        result = parse_standings(source, expected_teams=6)
        self.assertEqual(result["groups"][0]["group_key"], "overall")
        self.assertEqual(len(result["groups"][0]["entries"]), 6)

    def test_inconsistent_played_or_goal_difference_is_rejected(self):
        source = payload()
        source["children"][0]["standings"]["entries"][0]["stats"][0]["value"] = 2
        with self.assertRaisesRegex(StandingsError, "W-D-L mismatch"):
            parse_standings(source)


if __name__ == "__main__":
    unittest.main()
