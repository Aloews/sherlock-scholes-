import importlib.util
import io
import os
import sys
import unittest
from unittest import mock
from urllib.error import HTTPError

DOCS = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, DOCS)
SPEC = importlib.util.spec_from_file_location(
    "clubs_roster_transfermarkt",
    os.path.join(DOCS, "clubs_roster_transfermarkt.py"),
)
MODULE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MODULE)


class RosterCollectorTests(unittest.TestCase):
    def test_parser_keeps_injured_player_name_and_extracts_eur_value(self):
        page = """
        <table>
          <tr class="odd">
            <td><a href="/profil/spieler/123">Alex <span class="verletzt-table">injured</span> Player</a></td>
            <td class="rn_nummer">10</td>
            <td class="posrela"><span title="Centre-Forward"></span></td>
            <td>01/02/2000</td>
            <td><img title="France" class="flaggenrahmen"></td>
            <td><a href="/marktwertverlauf/spieler/123">€18.50m</a></td>
          </tr>
        </table>
        """
        rows = MODULE.parse_roster(page)
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["tm_player_id"], "123")
        self.assertIn("Alex", rows[0]["name"])
        self.assertIn("Player", rows[0]["name"])
        self.assertEqual(rows[0]["market_value_eur"], 18500000)

    def test_403_is_recorded_and_not_retried(self):
        error = HTTPError("https://example.test/club", 403, "Forbidden", {}, io.BytesIO(b"blocked"))
        with mock.patch.object(MODULE.urllib.request, "urlopen", side_effect=error) as request:
            result = MODULE.get("https://example.test/club")
        self.assertIsNone(result)
        self.assertEqual(MODULE.get.last_status, 403)
        self.assertEqual(MODULE.get.last_error, "http_403")
        self.assertEqual(request.call_count, 1)

    def test_429_is_recorded_and_not_retried(self):
        error = HTTPError("https://example.test/club", 429, "Too Many Requests", {}, io.BytesIO(b"slow"))
        with mock.patch.object(MODULE.urllib.request, "urlopen", side_effect=error) as request:
            result = MODULE.get("https://example.test/club")
        self.assertIsNone(result)
        self.assertEqual(MODULE.get.last_status, 429)
        self.assertEqual(request.call_count, 1)

    def test_bridge_failure_classifier_preserves_retryable_transport_errors(self):
        MODULE.get.last_status = 503
        MODULE.get.last_bytes = 0
        MODULE.get.last_error = "http_503"
        self.assertEqual(MODULE.classify_roster_bridge_failure(), "parse_empty")

        MODULE.get.last_status = None
        MODULE.get.last_bytes = 0
        MODULE.get.last_error = "TimeoutError"
        self.assertEqual(MODULE.classify_roster_bridge_failure(), "parse_empty")

        MODULE.get.last_status = 200
        MODULE.get.last_bytes = 0
        MODULE.get.last_error = None
        self.assertEqual(MODULE.classify_roster_bridge_failure(), "parse_empty")

    def test_real_missing_profile_is_not_retried_as_network_error(self):
        MODULE.get.last_status = 404
        MODULE.get.last_bytes = 0
        MODULE.get.last_error = "http_404"
        self.assertEqual(MODULE.classify_roster_bridge_failure(), "no_bridge")

    def test_rate_limit_is_source_wide_block(self):
        MODULE.get.last_status = 429
        MODULE.get.last_bytes = 0
        MODULE.get.last_error = "http_429"
        self.assertEqual(MODULE.classify_roster_bridge_failure(), "provider_blocked")

    def test_queue_uses_database_due_order_and_passes_configured_batch(self):
        expected = [{"club_key": "club-a", "transfermarkt_id": "1"}]
        with mock.patch.object(MODULE, "sb", return_value=expected) as request:
            rows = MODULE.clubs_to_do(500)
        self.assertEqual(rows, expected)
        args, kwargs = request.call_args
        self.assertEqual(args[0], "rpc/club_rosters_to_refresh")
        self.assertEqual(kwargs["body"], {"p_limit": 500})

    def test_refresh_state_records_success_only_after_confirmed_write(self):
        MODULE.get.last_status = 200
        MODULE.get.last_bytes = 12345
        MODULE.get.last_error = None
        with mock.patch.object(MODULE, "sb", return_value=True) as request:
            self.assertTrue(MODULE.record_roster_state("arsenal", "success", 28))
        args, kwargs = request.call_args
        self.assertEqual(args[0], "rpc/record_club_roster_refresh")
        self.assertEqual(kwargs["body"]["p_status"], "success")
        self.assertEqual(kwargs["body"]["p_roster_count"], 28)
        self.assertEqual(kwargs["body"]["p_response_bytes"], 12345)

    def test_bridge_lookup_stops_after_provider_block(self):
        MODULE.get.last_status = None
        MODULE.get.last_bytes = 0
        MODULE.get.last_error = None
        with mock.patch.object(MODULE, "sb", return_value=[
            {"cards": {"transfermarkt_id": "111"}},
            {"cards": {"transfermarkt_id": "222"}},
        ]), mock.patch.object(MODULE, "get", side_effect=lambda _url: _blocked_page()):
            result = MODULE.club_tm_id("club-a", None)
        self.assertIsNone(result[0])
        self.assertEqual(result[1], "provider blocked HTTP 403")


def _blocked_page():
    MODULE.get.last_status = 403
    MODULE.get.last_bytes = 0
    MODULE.get.last_error = "http_403"
    return None


if __name__ == "__main__":
    unittest.main()
