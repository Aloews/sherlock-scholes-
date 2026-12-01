import unittest
from datetime import date
from unittest.mock import Mock, patch

from young_talent_market_watch import (
    base_talent_score,
    build_snapshots,
    fetch_ranked_today,
    verified_honour_totals,
)


class YoungTalentMarketWatchTests(unittest.TestCase):
    def test_ranked_today_uses_date_scoped_rpc(self):
        rows = [{"card_id": "young", "score": 67.5}]
        response = Mock()
        response.json.return_value = rows
        response.raise_for_status.return_value = None
        with patch("young_talent_market_watch.requests.post", return_value=response) as post:
            result = fetch_ranked_today(
                "https://example.supabase.co/",
                "service-key",
                date(2026, 12, 1),
                limit=15,
            )

        self.assertEqual(result, rows)
        post.assert_called_once_with(
            "https://example.supabase.co/rest/v1/rpc/young_talent_market_watch_for_date",
            headers={
                "apikey": "service-key",
                "Authorization": "Bearer service-key",
                "Content-Type": "application/json",
            },
            json={"p_snapshot_date": "2026-12-01", "p_limit": 15},
            timeout=45,
        )
        response.raise_for_status.assert_called_once()

    def test_ranked_today_rejects_non_array_response(self):
        response = Mock()
        response.json.return_value = {"error": "unexpected shape"}
        response.raise_for_status.return_value = None
        with patch("young_talent_market_watch.requests.post", return_value=response):
            self.assertEqual(
                fetch_ranked_today(
                    "https://example.supabase.co",
                    "service-key",
                    date(2026, 12, 1),
                ),
                [],
            )

    def test_only_young_players_with_recent_source_dated_values_are_ranked(self):
        cards = [
            {
                "id": "young",
                "name": "Young Winner",
                "category": "player",
                "born_on": "2005-06-01",
                "market_value_eur": 50_000_000,
                "market_value_at": "2026-09-01",
                "transfermarkt_id": "123",
                "facts": {"honours": [{"title": "Победитель Лиги чемпионов УЕФА", "count": 1, "kind": "team"}]},
            },
            {
                "id": "stale",
                "name": "Stale Value",
                "category": "player",
                "born_on": "2005-06-01",
                "market_value_eur": 50_000_000,
                "market_value_at": "2025-01-01",
                "facts": {"honours": [{"title": "Трофей", "count": 3, "kind": "personal"}]},
            },
            {
                "id": "old",
                "name": "Older Player",
                "category": "player",
                "born_on": "2000-01-01",
                "market_value_eur": 100_000_000,
                "market_value_at": "2026-09-01",
            },
            {
                "id": "no-birth",
                "name": "Unknown Age",
                "category": "player",
                "born_on": None,
                "market_value_eur": 100_000_000,
                "market_value_at": "2026-09-01",
            },
        ]
        rows = build_snapshots(cards, date(2026, 10, 28), {
            "young": {"apps": 8, "goals": 4, "assists": 3, "minutes": 620,
                      "fetched_at": "2026-10-28T10:00:00+00:00"}
        })
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["card_id"], "young")
        self.assertEqual(rows[0]["verified_award_wins"], 1)
        self.assertEqual(rows[0]["season_goals"], 4)
        self.assertEqual(rows[0]["season_assists"], 3)
        self.assertEqual(rows[0]["season_minutes"], 620)
        self.assertEqual(rows[0]["source_url"], "https://www.transfermarkt.com/spieler/profil/spieler/123")

    def test_award_count_excludes_malformed_and_non_winning_outcomes(self):
        facts = {
            "honours": [
                {"title": "Золотой мяч", "count": 8, "kind": "personal"},
                {"title": "Победитель Лиги чемпионов УЕФА", "count": 3, "kind": "team"},
                {"title": "Финалист Лиги чемпионов УЕФА", "count": 2, "kind": "team"},
                {"title": "{{cite web |url=https", "count": 2022, "kind": "team"},
                {"title": "Награда", "count": 1, "kind": "personal"},
            ]
        }
        self.assertEqual(verified_honour_totals(facts), (3, 11))

    def test_score_rewards_verified_awards_and_higher_current_value(self):
        low, low_components = base_talent_score(22, 5_000_000, 0)
        high, high_components = base_talent_score(19, 50_000_000, 8)
        self.assertGreater(high, low)
        self.assertGreater(high_components["verified_award_wins"], low_components["verified_award_wins"])
        self.assertGreater(high_components["market_value"], low_components["market_value"])
        self.assertLessEqual(high, 80)
        self.assertGreaterEqual(low, 0)

    def test_fresh_season_output_increases_youth_candidate_score(self):
        without_stats, _ = base_talent_score(19, 50_000_000, 4)
        with_stats, components = base_talent_score(19, 50_000_000, 4, 20, 12, 8, 1500)
        self.assertGreater(with_stats, without_stats)
        self.assertGreater(components["current_season_output"], 0)
        self.assertGreater(components["current_season_minutes"], 0)

    def test_duplicate_award_records_do_not_double_count(self):
        facts = {
            "honours": [
                {"title": "Золотой мяч", "count": 8, "kind": "personal"},
                {"title": "Золотой мяч", "count": 8, "kind": "personal"},
            ]
        }
        self.assertEqual(verified_honour_totals(facts), (1, 8))


if __name__ == "__main__":
    unittest.main()
