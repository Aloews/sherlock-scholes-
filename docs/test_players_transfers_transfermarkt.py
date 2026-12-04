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
    "players_transfers_transfermarkt",
    os.path.join(DOCS, "players_transfers_transfermarkt.py"),
)
MODULE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MODULE)


class FakeResponse(io.BytesIO):
    status = 200

    def __enter__(self):
        return self

    def __exit__(self, *_args):
        self.close()


class TransferCollectorTests(unittest.TestCase):
    def test_empty_history_is_a_valid_provider_result(self):
        with mock.patch.object(
            MODULE.urllib.request, "urlopen",
            return_value=FakeResponse(b'{"transfers": []}'),
        ):
            payload = MODULE.get_json("https://example.test/transfer-history")
        self.assertEqual(payload, {"transfers": []})
        self.assertEqual(MODULE.get_json.last_status, 200)
        self.assertIsNone(MODULE.get_json.last_error)

    def test_missing_transfer_array_is_not_misclassified_as_no_transfers(self):
        with mock.patch.object(
            MODULE.urllib.request, "urlopen",
            return_value=FakeResponse(b'{"message": "challenge"}'),
        ):
            payload = MODULE.get_json("https://example.test/transfer-history")
        self.assertIsNone(payload)
        self.assertEqual(MODULE.get_json.last_error, "unexpected_transfer_payload")

    def test_403_stops_without_retrying_or_faking_empty_history(self):
        error = HTTPError(
            "https://example.test/transfer-history", 403, "Forbidden", {}, io.BytesIO(b"blocked")
        )
        with mock.patch.object(MODULE.urllib.request, "urlopen", side_effect=error) as request:
            payload = MODULE.get_json("https://example.test/transfer-history")
        self.assertIsNone(payload)
        self.assertEqual(MODULE.get_json.last_status, 403)
        self.assertEqual(MODULE.get_json.last_error, "http_403")
        self.assertEqual(request.call_count, 1)

    def test_429_stops_without_retrying(self):
        error = HTTPError(
            "https://example.test/transfer-history", 429, "Too Many Requests", {}, io.BytesIO(b"slow")
        )
        with mock.patch.object(MODULE.urllib.request, "urlopen", side_effect=error) as request:
            payload = MODULE.get_json("https://example.test/transfer-history")
        self.assertIsNone(payload)
        self.assertEqual(MODULE.get_json.last_status, 429)
        self.assertEqual(request.call_count, 1)

    def test_404_is_explicit_not_found_not_network_failure(self):
        error = HTTPError(
            "https://example.test/transfer-history", 404, "Not Found", {}, io.BytesIO(b"missing")
        )
        with mock.patch.object(MODULE.urllib.request, "urlopen", side_effect=error):
            payload = MODULE.get_json("https://example.test/transfer-history")
        self.assertEqual(payload, {"transfers": []})
        self.assertEqual(MODULE.get_json.last_status, 404)

    def test_refresh_state_rpc_records_successful_empty_history(self):
        with mock.patch.object(MODULE, "sb", return_value=True) as request:
            self.assertTrue(MODULE.record_refresh("123", "no_transfers", 0, 200, None))
        args, kwargs = request.call_args
        self.assertEqual(args[0], "rpc/record_player_transfer_refresh")
        self.assertEqual(kwargs["body"]["p_tm_id"], "123")
        self.assertEqual(kwargs["body"]["p_status"], "no_transfers")
        self.assertEqual(kwargs["body"]["p_transfer_count"], 0)

    def test_refresh_state_rpc_failure_is_not_reported_as_success(self):
        with mock.patch.object(MODULE, "sb", return_value=None):
            self.assertFalse(MODULE.record_refresh("123", "failed", error="timeout"))

    def test_transfer_payload_parser_preserves_fee_text_and_validates_date(self):
        payload = {
            "transfers": [{
                "url": "/spieler/123/transfers/spieler/123/transfer_id/456",
                "dateUnformatted": "2024-07-01",
                "season": "24/25",
                "from": {"clubName": "Club A", "href": "/verein/10"},
                "to": {"clubName": "Club B", "href": "/verein/20"},
                "fee": "€18.50m",
                "marketValue": "€20.00m",
            }]
        }
        rows = MODULE.parse_transfers(payload)
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["transfer_id"], "456")
        self.assertEqual(rows[0]["moved_on"], "2024-07-01")
        self.assertEqual(rows[0]["fee_eur"], 18500000)
        self.assertEqual(rows[0]["from_tm_id"], "10")
        self.assertEqual(rows[0]["to_tm_id"], "20")


if __name__ == "__main__":
    unittest.main()
