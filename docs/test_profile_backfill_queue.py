import sys
import urllib.error
import subprocess
import unittest
from unittest.mock import patch, call
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import profile_backfill_queue as worker
from profile_backfill_queue import classify_result, usable_photo, rpc_status, result_exit_code, final_job_results


class SupabaseRequestDiagnosticsTests(unittest.TestCase):
    def test_http_error_includes_safe_status_and_response_body(self):
        error_body = b'{"message":"statement timeout","hint":"query exceeded limit"}'
        error = urllib.error.HTTPError(
            "https://example.supabase.co/rest/v1/rpc/test", 500,
            "Internal Server Error", {}, __import__("io").BytesIO(error_body)
        )
        with patch.dict("os.environ", {"SUPABASE_URL":"https://example.supabase.co",
                                      "SUPABASE_KEY":"test-secret-key"}), patch(
            "urllib.request.urlopen", side_effect=error
        ):
            with self.assertRaisesRegex(RuntimeError, "Supabase HTTP 500") as caught:
                worker.request("rpc/test", method="POST", body={"p_limit": 1})
        self.assertIn("statement timeout", str(caught.exception))
        self.assertNotIn("test-secret-key", str(caught.exception))
        self.assertNotIn("Authorization", str(caught.exception))

    def test_http_error_redacts_bearer_and_named_credentials(self):
        error_body = (
            b'{"message":"statement timeout",'
            b'"Authorization":"Bearer upstream-auth-secret",'
            b'"api_key":"upstream-api-secret",'
            b'"access_token":"upstream-access-secret",'
            b'"refresh_token":"upstream-refresh-secret",'
            b'"SUPABASE_KEY":"configured-secret"}'
        )
        error = urllib.error.HTTPError(
            "https://example.supabase.co/rest/v1/rpc/test", 500,
            "Internal Server Error", {}, __import__("io").BytesIO(error_body)
        )
        with patch.dict("os.environ", {
            "SUPABASE_URL": "https://example.supabase.co",
            "SUPABASE_KEY": "configured-secret",
        }), patch("urllib.request.urlopen", side_effect=error):
            with self.assertRaisesRegex(RuntimeError, "Supabase HTTP 500") as caught:
                worker.request("rpc/test", method="POST", body={"p_limit": 1})

        diagnostic = str(caught.exception)
        self.assertIn("statement timeout", diagnostic)
        for secret in (
            "upstream-auth-secret",
            "upstream-api-secret",
            "upstream-access-secret",
            "upstream-refresh-secret",
            "configured-secret",
        ):
            self.assertNotIn(secret, diagnostic)
        self.assertGreaterEqual(diagnostic.count("[REDACTED]"), 5)



class ProfileBackfillQueueMaintenanceTests(unittest.TestCase):
    def test_repair_only_increases_retry_budget_for_pending_zero_attempt_jobs(self):
        jobs=[{"id":12001},{"id":12002}]
        with patch.object(worker,"request",side_effect=[jobs,jobs]) as request_mock:
            self.assertEqual(worker.repair_zero_attempt_pending_jobs(),2)
        request_mock.assert_has_calls([
            call("profile_backfill_jobs",{
                "select":"id",
                "status":"eq.pending",
                "attempts":"eq.0",
                "max_attempts":"eq.0",
                "task_type":"in.(photo_qid,photo_tm,photo_sw,season_stats)",
                "limit":"500",
            }),
            call("profile_backfill_jobs",{
                "id":"in.(12001,12002)",
                "status":"eq.pending",
                "attempts":"eq.0",
                "max_attempts":"eq.0",
                "select":"id",
            },method="PATCH",body={"max_attempts":3}),
        ])

    def test_repair_is_noop_when_no_unclaimable_jobs(self):
        with patch.object(worker,"request",return_value=[]) as request_mock:
            self.assertEqual(worker.repair_zero_attempt_pending_jobs(),0)
        request_mock.assert_called_once()

    def test_repair_fails_closed_on_partial_patch(self):
        with patch.object(worker,"request",side_effect=[[{"id":1},{"id":2}],[{"id":1}]]):
            with self.assertRaisesRegex(RuntimeError,"expected 2 rows, updated 1"):
                worker.repair_zero_attempt_pending_jobs()

    def test_exhausted_pending_rows_are_marked_failed_without_resetting_attempts(self):
        rows=[{"id":16086,"attempts":3,"max_attempts":3},{"id":16089,"attempts":3,"max_attempts":3}]
        with patch.object(worker,"request",side_effect=[rows,rows]) as request_mock:
            self.assertEqual(worker.fail_exhausted_pending_jobs(),2)
        request_mock.assert_has_calls([
            call("profile_backfill_jobs",{
                "select":"id,attempts,max_attempts",
                "status":"eq.pending",
                "attempts":"gt.0",
                "task_type":"in.(photo_qid,photo_tm,photo_sw,season_stats)",
                "id":"gt.0",
                "order":"id.asc",
                "limit":"500",
            }),
            call("profile_backfill_jobs",{
                "id":"in.(16086,16089)",
                "status":"eq.pending",
                "attempts":"eq.3",
                "max_attempts":"eq.3",
                "select":"id",
            },method="PATCH",body={"status":"failed"}),
        ])

    def test_exhausted_pending_partial_update_fails_closed(self):
        rows=[{"id":1,"attempts":3,"max_attempts":3},{"id":2,"attempts":3,"max_attempts":3}]
        with patch.object(worker,"request",side_effect=[rows,[{"id":1}]]):
            with self.assertRaisesRegex(RuntimeError,"expected 2 rows, updated 1"):
                worker.fail_exhausted_pending_jobs()

    def test_exhausted_pending_repair_preserves_claimable_rows(self):
        rows=[{"id":1,"attempts":0,"max_attempts":3}]
        with patch.object(worker,"request",return_value=rows) as request_mock:
            self.assertEqual(worker.fail_exhausted_pending_jobs(),0)
        request_mock.assert_called_once()

    def test_enqueue_rpc_is_skipped_when_running_work_exists(self):
        with patch.object(worker,"request",return_value=[{"id":99}]) as request_mock, patch.object(
            worker,"rpc"
        ) as rpc_mock:
            self.assertEqual(worker.enqueue_if_queue_empty(100),0)
        request_mock.assert_called_once_with("profile_backfill_jobs",{
            "select":"id",
            "status":"eq.running",
            "limit":"1",
        })
        rpc_mock.assert_not_called()

    def test_enqueue_rpc_is_skipped_when_claimable_pending_work_exists(self):
        with patch.object(worker,"request",side_effect=[[],[{"id":99,"attempts":0,"max_attempts":3}]]) as request_mock, patch.object(
            worker,"rpc"
        ) as rpc_mock:
            self.assertEqual(worker.enqueue_if_queue_empty(100),0)
        request_mock.assert_has_calls([
            call("profile_backfill_jobs",{"select":"id","status":"eq.running","limit":"1"}),
            call("profile_backfill_jobs",{
                "select":"id,attempts,max_attempts",
                "status":"eq.pending",
                "id":"gt.0",
                "order":"id.asc",
                "limit":"500",
            }),
        ])
        rpc_mock.assert_not_called()

    def test_enqueue_rpc_does_not_treat_exhausted_pending_rows_as_work(self):
        exhausted=[{"id":99,"attempts":3,"max_attempts":3}]
        with patch.object(worker,"request",side_effect=[[],exhausted]) as request_mock, patch.object(
            worker,"rpc",return_value=7
        ) as rpc_mock:
            self.assertEqual(worker.enqueue_if_queue_empty(100),7)
        self.assertEqual(request_mock.call_count,2)
        rpc_mock.assert_called_once_with("enqueue_profile_backfill_jobs",{"p_limit":100})

    def test_enqueue_guard_pages_past_exhausted_pending_rows(self):
        exhausted=[{"id":i,"attempts":3,"max_attempts":3} for i in range(1,501)]
        claimable=[{"id":501,"attempts":0,"max_attempts":3}]
        with patch.object(worker,"request",side_effect=[[],exhausted,claimable]) as request_mock, patch.object(
            worker,"rpc"
        ) as rpc_mock:
            self.assertEqual(worker.enqueue_if_queue_empty(100),0)
        self.assertEqual(request_mock.call_args_list[2],call("profile_backfill_jobs",{
            "select":"id,attempts,max_attempts",
            "status":"eq.pending",
            "id":"gt.500",
            "order":"id.asc",
            "limit":"500",
        }))
        rpc_mock.assert_not_called()

    def test_enqueue_rpc_runs_only_when_no_runnable_work_exists(self):
        with patch.object(worker,"request",side_effect=[[],[]]) as request_mock, patch.object(
            worker,"rpc",return_value=7
        ) as rpc_mock:
            self.assertEqual(worker.enqueue_if_queue_empty(100),7)
        self.assertEqual(request_mock.call_count,2)
        rpc_mock.assert_called_once_with("enqueue_profile_backfill_jobs",{"p_limit":100})

    def test_pending_rows_with_invalid_retry_counters_fail_closed(self):
        with patch.object(worker,"request",side_effect=[[],[{"id":1,"attempts":None,"max_attempts":3}]]), patch.object(
            worker,"rpc"
        ) as rpc_mock:
            with self.assertRaisesRegex(RuntimeError,"missing valid retry counters"):
                worker.enqueue_if_queue_empty(100)
        rpc_mock.assert_not_called()

    def test_enqueue_limit_cannot_exceed_database_rpc_limit(self):
        with patch.dict("os.environ",{"SUPABASE_URL":"https://example.supabase.co","SUPABASE_KEY":"test-key"}), patch(
            "sys.argv",["profile_backfill_queue.py","--enqueue-limit","1001"]
        ), patch.object(worker,"request") as request_mock:
            with self.assertRaises(SystemExit):
                worker.main()
        request_mock.assert_not_called()


class SoccerWikiPhotoTests(unittest.TestCase):
    card_id = "642fc812-0b0b-4902-8cd1-7e178da734de"

    def run_photo_sw(self, card, profiles, reachable=True):
        url = next((row["photo_url"] for row in profiles if row.get("photo_url")), None)
        writes = []

        def fake_request(path, params=None, method="GET", body=None):
            if path == "cards" and method == "GET" and params.get("select") == "id,name,name_en,country,photo_url,born_on":
                return [card]
            if path == "soccerwiki_player":
                return profiles
            if path == "cards" and method == "PATCH":
                writes.append(body["photo_url"])
                return [{"id": self.card_id, "photo_url": body["photo_url"]}]
            if path == "cards":
                return [{"id": self.card_id, "photo_url": writes[-1] if writes else None}]
            raise AssertionError(f"unexpected request: {path} {method} {params}")

        with patch("profile_backfill_queue.request", side_effect=fake_request), patch(
            "profile_backfill_queue.image_reachable", return_value=reachable
        ):
            output, exit_code = worker.run_collector({"task_type": "photo_sw", "card_id": self.card_id})
        return output, exit_code, writes

    def test_photo_sw_writes_and_verifies_identity_matched_source(self):
        url = "https://cdn.soccerwiki.org/images/player/149111.png"
        card = {"id": self.card_id, "name": "Саид Эль-Мала", "name_en": "Saïd El Mala", "country": "DE"}
        profile = {"name": "Saïd El Mala", "full_name": "Saïd El Mala", "photo_url": url, "nation_code": "GER"}
        output, exit_code, writes = self.run_photo_sw(card, [profile])

        self.assertEqual(exit_code, 0)
        self.assertEqual(writes, [url])
        self.assertIn("Фото найдено: 1", output)
        self.assertIn("Источник: Soccer Wiki", output)

    def test_photo_sw_selects_matching_row_not_first_duplicate(self):
        url = "https://cdn.soccerwiki.org/images/player/50841.png"
        card = {"id": self.card_id, "name": "Diego Rodríguez", "name_en": "Diego Rodríguez", "country": "ES"}
        profiles = [
            {"name": "Dominik Sarapata", "full_name": "Dominik Sarapata",
             "photo_url": "https://cdn.soccerwiki.org/images/player/153517.png", "nation_code": "POL"},
            {"name": "Diego Rodríguez", "full_name": "Diego Martín Rodríguez",
             "photo_url": url, "nation_code": "ESP"},
        ]
        output, exit_code, writes = self.run_photo_sw(card, profiles)

        self.assertEqual(exit_code, 0)
        self.assertEqual(writes, [url])
        self.assertIn("Источник: Soccer Wiki", output)

    def test_photo_sw_rejects_wrong_person_even_when_photo_is_reachable(self):
        card = {"id": self.card_id, "name": "Tobias Breum-Harild",
                "name_en": "Tobias Breum-Harild", "country": "DK"}
        profiles = [{"name": "Dominik Sarapata", "full_name": "Dominik Sarapata",
                     "photo_url": "https://cdn.soccerwiki.org/images/player/153517.png",
                     "nation_code": "POL"}]
        output, exit_code, writes = self.run_photo_sw(card, profiles)

        self.assertEqual(exit_code, 0)
        self.assertEqual(writes, [])
        self.assertEqual(classify_result(exit_code, output, False), "no_data")

    def test_profile_match_rejects_ambiguous_single_token_namesake(self):
        card = {"name": "Ramires", "name_en": "Ramires", "country": "BR"}
        profile = {
            "name": "Ramires Barbosa",
            "full_name": "Ramires Barbosa",
            "photo_url": "https://cdn.soccerwiki.org/images/player/123.png",
            "nation_code": "BRA",
        }
        self.assertFalse(worker.profile_matches_card(card, profile))

    def test_photo_sw_accepts_surname_first_mononym_when_birth_date_matches(self):
        url = "https://cdn.soccerwiki.org/images/player/456.png"
        card = {
            "id": self.card_id, "name": "Neymar", "name_en": "Neymar",
            "country": "BR", "born_on": "1992-02-05",
        }
        profile = {
            "name": "Júnior Neymar",
            "full_name": "Neymar da Silva Santos Júnior",
            "born_on": "1992-02-05",
            "photo_url": url,
            "nation_code": "BRA",
        }
        output, exit_code, writes = self.run_photo_sw(card, [profile])

        self.assertEqual(exit_code, 0)
        self.assertEqual(writes, [url])
        self.assertIn("Источник: Soccer Wiki", output)

    def test_profile_match_rejects_conflicting_birth_dates(self):
        card = {
            "name": "Neymar", "name_en": "Neymar",
            "country": "BR", "born_on": "1992-02-05",
        }
        profile = {
            "name": "Neymar", "full_name": "Neymar",
            "born_on": "1985-02-05",
            "photo_url": "https://cdn.soccerwiki.org/images/player/456.png",
            "nation_code": "BRA",
        }
        self.assertFalse(worker.profile_matches_card(card, profile))

    def test_profile_match_accepts_exact_single_token_name(self):
        card = {"name": "Neymar", "name_en": "Neymar", "country": "BR"}
        profile = {
            "name": "Neymar",
            "full_name": "Neymar",
            "photo_url": "https://cdn.soccerwiki.org/images/player/456.png",
            "nation_code": "BRA",
        }
        self.assertTrue(worker.profile_matches_card(card, profile))

    def test_photo_sw_rejects_country_conflict(self):
        card = {"id": self.card_id, "name": "Diego Rodríguez",
                "name_en": "Diego Rodríguez", "country": "ES"}
        profiles = [{"name": "Diego Rodríguez", "full_name": "Diego Martín Rodríguez",
                     "photo_url": "https://cdn.soccerwiki.org/images/player/50841.png",
                     "nation_code": "ARG"}]
        output, exit_code, writes = self.run_photo_sw(card, profiles)

        self.assertEqual(exit_code, 0)
        self.assertEqual(writes, [])
        self.assertEqual(classify_result(exit_code, output, False), "no_data")

    def test_photo_sw_unreachable_source_is_retryable(self):
        url = "https://cdn.soccerwiki.org/images/player/149111.png"
        card = {"id": self.card_id, "name": "Player One", "name_en": "Player One", "country": None}
        profile = {"name": "Player One", "full_name": "Player One", "photo_url": url, "nation_code": None}
        output, exit_code, writes = self.run_photo_sw(card, [profile], reachable=False)

        self.assertNotEqual(exit_code, 0)
        self.assertEqual(writes, [])
        self.assertEqual(classify_result(exit_code, output, False), "retry")

    def test_photo_sw_rejects_single_token_name_matching_longer_identity(self):
        card = {"id": self.card_id, "name": "Ronaldo", "name_en": "Ronaldo", "country": None}
        profiles = [{
            "name": "Cristiano Ronaldo",
            "full_name": "Cristiano Ronaldo dos Santos Aveiro",
            "photo_url": "https://cdn.soccerwiki.org/images/player/149111.png",
            "nation_code": None,
        }]
        output, exit_code, writes = self.run_photo_sw(card, profiles)

        self.assertEqual(exit_code, 0)
        self.assertEqual(writes, [])
        self.assertEqual(classify_result(exit_code, output, False), "no_data")

    def test_photo_sw_missing_source_is_no_data(self):
        card = {"id": self.card_id, "name": "Player One", "name_en": "Player One", "country": None}
        output, exit_code, writes = self.run_photo_sw(card, [])

        self.assertEqual(exit_code, 0)
        self.assertEqual(writes, [])
        self.assertEqual(classify_result(exit_code, output, False), "no_data")



class TransfermarktFallbackTests(unittest.TestCase):
    def setUp(self):
        worker.TRANSFERMARKT_BLOCKED_THIS_RUN = False

    job = {
        "task_type": "photo_tm",
        "transfermarkt_id": "1288921",
        "wikidata_qid": "Q133865873",
        "card_id": "9d06be47-0dd0-497e-ba58-9bdf6a265d7d",
    }

    def test_photo_qid_job_does_not_repeat_transfermarkt_or_soccwerwiki(self):
        job = {**self.job, "task_type": "photo_qid"}
        qid_empty = subprocess.CompletedProcess(
            args=[], returncode=0, stdout="Фото найдено : 0 (P18 0)"
        )
        original = worker.run_collector
        with patch("profile_backfill_queue.subprocess.run", return_value=qid_empty) as run, patch(
            "profile_backfill_queue.run_collector"
        ) as fallback:
            output, exit_code = original(job)
        self.assertEqual(exit_code, 0)
        self.assertEqual(run.call_count, 1)
        self.assertIn("cards_photo_from_qid.py", run.call_args.args[0][1])
        fallback.assert_not_called()
        self.assertNotIn("Transfermarkt attempt", output)

    def test_transfermarkt_job_does_not_repeat_wikidata(self):
        tm_found = subprocess.CompletedProcess(
            args=[], returncode=0, stdout="Portraits found : 1\nWritten : 1"
        )
        original = worker.run_collector
        with patch("profile_backfill_queue.subprocess.run", return_value=tm_found) as run, patch(
            "profile_backfill_queue.run_collector"
        ) as fallback:
            output, exit_code = original(self.job)
        self.assertEqual(exit_code, 0)
        self.assertEqual(run.call_count, 1)
        self.assertIn("cards_photo_transfermarkt.py", run.call_args.args[0][1])
        fallback.assert_not_called()
        self.assertIn("Источник: Transfermarkt", output)
        self.assertNotIn("cards_photo_from_qid.py", str(run.call_args.args[0]))

    def test_soccwerwiki_is_fallback_after_transfermarkt_has_no_photo(self):
        tm_empty = subprocess.CompletedProcess(
            args=[], returncode=0, stdout="Портретов найдено : 0\nЗаписано : 0"
        )
        original = worker.run_collector
        calls = []

        def fallback(job):
            calls.append(job["task_type"])
            if job["task_type"] == "photo_sw":
                return "Фото найдено: 1\nЗаписано: 1\nИсточник: Soccer Wiki", 0
            return original(job)

        with patch("profile_backfill_queue.subprocess.run", return_value=tm_empty), patch(
            "profile_backfill_queue.run_collector", side_effect=fallback
        ):
            output, exit_code = original(self.job)
        self.assertEqual(exit_code, 0)
        self.assertEqual(calls, ["photo_sw"])
        self.assertIn("Soccer Wiki fallback", output)
        self.assertIn("Источник: Soccer Wiki", output)

    def test_transport_failure_still_attempts_soccwerwiki_before_retry(self):
        tm_failed = subprocess.CompletedProcess(
            args=[], returncode=1,
            stdout="Портретов найдено: 0\nRegional portrait requests: www.transfermarkt.com:transient_empty_response\nПРОФИЛЕЙ ПОТЕРЯНО: 1"
        )
        original = worker.run_collector
        calls = []

        def fallback(job):
            calls.append(job["task_type"])
            if job["task_type"] == "photo_sw":
                return "Фото найдено: 0\nNo identity-verified Soccer Wiki photo matches card", 0
            return original(job)

        with patch("profile_backfill_queue.subprocess.run", return_value=tm_failed), patch(
            "profile_backfill_queue.run_collector", side_effect=fallback
        ):
            output, exit_code = original(self.job)
        self.assertNotEqual(exit_code, 0)
        self.assertEqual(calls, ["photo_sw"])
        self.assertIn("Soccer Wiki fallback", output)
        self.assertIn("transient_empty_response", output)

    def test_403_opens_worker_circuit_and_remaining_jobs_skip_transfermarkt(self):
        blocked = subprocess.CompletedProcess(
            args=[], returncode=1,
            stdout=(
                "Портретов найдено: 0\\n"
                "Regional portrait requests: www.transfermarkt.com:blocked_http "
                "status=403 bytes=0"
            ),
        )
        original = worker.run_collector

        def fallback(job):
            if job["task_type"] == "photo_sw":
                return "Фото найдено: 0\\nNo identity-verified Soccer Wiki photo matches card", 0
            return original(job)

        with patch("profile_backfill_queue.subprocess.run", return_value=blocked) as tm_run, patch(
            "profile_backfill_queue.run_collector", side_effect=fallback
        ):
            first_output, first_exit = original(self.job)
            self.assertTrue(worker.TRANSFERMARKT_BLOCKED_THIS_RUN)
            second_output, second_exit = original(self.job)

        self.assertNotEqual(first_exit, 0)
        self.assertNotEqual(second_exit, 0)
        self.assertEqual(tm_run.call_count, 1)
        self.assertIn("circuit opened", first_output)
        self.assertIn("circuit open", second_output)
        self.assertIn("Soccer Wiki fallback", second_output)

    def test_source_block_detector_only_opens_on_block_or_rate_limit(self):
        self.assertTrue(worker.transfermarkt_source_blocked("blocked_http status=403"))
        self.assertTrue(worker.transfermarkt_source_blocked("HTTP 429"))
        self.assertTrue(worker.transfermarkt_source_blocked("robot_check"))
        self.assertFalse(worker.transfermarkt_source_blocked("HTTP 503 timeout"))
        self.assertFalse(worker.transfermarkt_source_blocked("HTTP 404 not found"))

    def test_soccwerwiki_fills_photo_after_transient_transfermarkt_failure(self):
        tm_failed = subprocess.CompletedProcess(
            args=[], returncode=1,
            stdout="Портретов найдено: 0\nRegional portrait requests: www.transfermarkt.com:transient_empty_response\nПРОФИЛЕЙ ПОТЕРЯНО: 1"
        )
        original = worker.run_collector
        calls = []

        def fallback(job):
            calls.append(job["task_type"])
            if job["task_type"] == "photo_sw":
                return "Фото найдено: 1\nЗаписано: 1\nИсточник: Soccer Wiki", 0
            return original(job)

        with patch("profile_backfill_queue.subprocess.run", return_value=tm_failed), patch(
            "profile_backfill_queue.run_collector", side_effect=fallback
        ):
            output, exit_code = original(self.job)
        self.assertEqual(exit_code, 0)
        self.assertEqual(calls, ["photo_sw"])
        self.assertIn("Источник: Soccer Wiki", output)


class QueueResultTests(unittest.TestCase):
    def test_only_readback_marks_success(self):
        self.assertEqual(classify_result(0, "written 1", True), "succeeded")
        self.assertEqual(
            classify_result(0, "Портретов найдено : 0\nЗаписано : 0", False),
            "no_data",
        )
        self.assertEqual(
            classify_result(0, "Портретов найдено : 1\nЗаписано : 1", False),
            "retry",
        )
        self.assertEqual(
            classify_result(0, "Строк статистики : 0\nБез матчей : 1", False),
            "no_data",
        )
        self.assertEqual(classify_result(0, "Строк статистики : 1", False), "retry")

    def test_transport_loss_is_retryable(self):
        self.assertEqual(classify_result(1, "HTTP 503", False), "retry")
        self.assertEqual(classify_result(0, "ПРОФИЛЕЙ ПОТЕРЯНО: 1", False), "retry")
        self.assertEqual(classify_result(0, "профилей потеряно: 1", False), "retry")
        self.assertEqual(classify_result(0, "ПРОФИЛЕЙ ПОТЕРЯНО: 1", True), "succeeded")

    def test_regional_transfermarkt_no_response_is_retryable_not_no_data(self):
        output = (
            "Портретов найдено : 0\\n"
            "Regional portrait requests: www.transfermarkt.com:no_response | "
            "www.transfermarkt.nl:no_response | www.transfermarkt.co.uk:no_response"
        )
        self.assertEqual(classify_result(0, output, False), "retry")

    def test_regional_transfermarkt_throttling_is_retryable_not_no_data(self):
        output = (
            "Портретов найдено : 0\\n"
            "Regional portrait requests: www.transfermarkt.com:http_429 | "
            "www.transfermarkt.nl:http_503"
        )
        self.assertEqual(classify_result(0, output, False), "retry")

    def test_only_terminal_failures_fail_the_run(self):
        self.assertEqual(result_exit_code([{"status": "succeeded"}]), 0)
        self.assertEqual(result_exit_code([{"status": "no_data"}]), 0)
        self.assertEqual(result_exit_code([{"status": "pending"}]), 0)
        self.assertEqual(result_exit_code([{"status": "failed"}]), 1)
        self.assertEqual(
            result_exit_code([{"status": "succeeded"}, {"status": "pending"}]), 0
        )
        # A retryable task remains pending for a later scheduled run.
        self.assertEqual(result_exit_code([
            {"job_id": 44, "status": "pending"},
            {"job_id": 44, "status": "succeeded"},
        ]), 0)
        self.assertEqual(result_exit_code([
            {"job_id": 44, "status": "succeeded"},
            {"job_id": 44, "status": "pending"},
        ]), 0)
        self.assertEqual(len(final_job_results([
            {"job_id": 44, "status": "pending"},
            {"job_id": 44, "status": "succeeded"},
            {"job_id": 45, "status": "no_data"},
        ])), 2)

    def test_empty_source_is_not_success(self):
        self.assertNotEqual(classify_result(0, "portrait not found", False), "succeeded")

    def test_placeholder_portraits_are_not_verified(self):
        self.assertFalse(usable_photo("https://img.example/portrait/big/default.jpg"))
        self.assertFalse(usable_photo("https://img.example/dummy.png"))
        self.assertFalse(usable_photo("file:///tmp/player.jpg"))
        self.assertFalse(usable_photo("javascript:alert(1)"))
        self.assertFalse(usable_photo("https:///missing-host.jpg"))
        self.assertTrue(usable_photo("https://img.example/player/123.jpg"))

    def test_rpc_status_unwraps_postgrest_scalar_shapes(self):
        self.assertEqual(rpc_status("pending"), "pending")
        self.assertEqual(rpc_status(["pending"]), "pending")
        self.assertEqual(rpc_status({"finish_profile_backfill_job": ["failed"]}), "failed")


class BackfillMigrationSafetyTests(unittest.TestCase):
    def test_nl_fallback_retry_migration_requeues_only_missing_photo_tasks(self):
        migration = (Path(__file__).resolve().parents[1] / "supabase" / "migrations" /
                     "20261023130000_profile_backfill_retry_after_nl_fallback.sql")
        sql = migration.read_text(encoding="utf-8").lower()
        self.assertIn("set status = 'pending'", sql)
        self.assertIn("j.status = 'no_data'", sql)
        self.assertIn("j.task_type in ('photo_qid', 'photo_tm')", sql)
        self.assertIn("nullif(btrim(c.photo_url), '') is null", sql)
        self.assertIn("coalesce(nullif(btrim(j.transfermarkt_id), ''), nullif(btrim(c.transfermarkt_id), '')) is not null", sql)
        self.assertIn("attempts = 0", sql)
        self.assertIn("transfermarkt_id = coalesce", sql)
        self.assertNotIn("set status = 'succeeded'", sql)

    def test_retry_migration_only_requeues_missing_photo_tasks_with_transfermarkt_id(self):
        migration = (Path(__file__).resolve().parents[1] / "supabase" / "migrations" /
                     "20261023120000_profile_backfill_retry_no_data_after_regional_fallback.sql")
        sql = migration.read_text(encoding="utf-8").lower()
        self.assertIn("j.status = 'no_data'", sql)
        self.assertIn("j.task_type in ('photo_qid', 'photo_tm')", sql)
        self.assertIn("coalesce(nullif(btrim(j.transfermarkt_id), ''), nullif(btrim(c.transfermarkt_id), '')) is not null", sql)
        self.assertIn("wikidata_qid = coalesce(nullif(btrim(j.wikidata_qid), ''), nullif(btrim(c.wikidata_qid), ''))", sql)
        self.assertIn("nullif(btrim(c.photo_url), '') is null", sql)
        self.assertIn("attempts = 0", sql)
        self.assertNotIn("status = 'succeeded'", sql)


if __name__ == "__main__":
    unittest.main()
