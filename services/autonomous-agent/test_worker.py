import io
import json
import os
import tempfile
import unittest
import urllib.error
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from worker import compose_issue_task, context_excerpt, extract_patch, missing_required_paths, patch_file_context, required_paths_from_task, run_command, safe_path, starimg_request, extract_single_file_patch, starimg_stream_completion, starimg_anthropic_stream_completion, ask_starimg, extract_full_file_content, write_full_file_content, github_actions_check_summary


class WorkerPolicyTests(unittest.TestCase):
    def test_allowed_paths(self):
        self.assertTrue(safe_path("src/features/example.ts"))
        self.assertTrue(safe_path("services/football-dynasty/src/main.rs"))
        self.assertTrue(safe_path("docs/MAP.md"))

    def test_restricted_paths(self):
        for path in (
            ".github/workflows/ci.yml",
            "services/autonomous-agent/worker.py",
            "package.json",
            "package-lock.json",
            "supabase/.env",
            "docs/../.env",
            "../../src/secret.ts",
            "/src/absolute.ts",
            "src/.env.production",
        ):
            self.assertFalse(safe_path(path), path)

    def test_ush_adapter_allows_only_rust_migration_and_validation_surfaces(self):
        from worker import allowed_prefixes_for_repo

        prefixes = allowed_prefixes_for_repo("Aloews/russian-dev-projects")
        for path in (
            "universal-service-hub/src/main.rs",
            "universal-service-hub/src/task_state.rs",
            "universal-service-hub/rust-migrations/0005_dispatcher.sql",
            "universal-service-hub/tests/tenant_isolation.rs",
            "universal-service-hub/docs/MAP.md",
            "universal-service-hub/Cargo.toml",
            "universal-service-hub/Dockerfile",
            "universal-service-hub/README.md",
        ):
            self.assertTrue(safe_path(path, prefixes), path)

        for path in (
            "universal-service-hub/.env.production",
            "universal-service-hub/Cargo.lock",
            "universal-service-hub/.github/workflows/ci.yml",
            "universal-service-hub/target/debug/app",
            "universal-service-hub/secrets/provider.json",
            "universal-service-hub/src/../../.env",
        ):
            self.assertFalse(safe_path(path, prefixes), path)

    def test_ush_rust_validation_uses_ush_manifest_and_never_football_dynasty_manifest(self):
        from worker import Worker

        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            manifest = root / "universal-service-hub" / "Cargo.toml"
            source = root / "universal-service-hub" / "src" / "main.rs"
            source.parent.mkdir(parents=True)
            manifest.parent.mkdir(parents=True, exist_ok=True)
            manifest.write_text("[package]\nname = \"universal-service-hub\"\n", encoding="utf-8")
            source.write_text("fn main() {}\n", encoding="utf-8")
            worker = Worker.__new__(Worker)

            with patch("worker.run_command", return_value="") as run:
                worker._validate(root, ["universal-service-hub/src/main.rs"], full=True)

        commands = [call.args[0] for call in run.call_args_list]
        self.assertTrue(any(
            command[:4] == ["cargo", "fmt", "--manifest-path", "universal-service-hub/Cargo.toml"]
            for command in commands
        ))
        self.assertTrue(any(
            command[:4] == ["cargo", "clippy", "--manifest-path", "universal-service-hub/Cargo.toml"]
            for command in commands
        ))
        self.assertTrue(any(
            command[:4] == ["cargo", "test", "--manifest-path", "universal-service-hub/Cargo.toml"]
            for command in commands
        ))
        self.assertFalse(any("services/football-dynasty/Cargo.toml" in command for command in commands))

    def test_ush_execution_scope_forces_one_repository_and_only_ush_paths(self):
        from worker import (
            USH_ALLOWED_PREFIXES,
            USH_PROJECT_ADAPTER,
            USH_REPOSITORY,
            allowed_prefixes_for_repo,
            configured_repositories,
        )

        with patch.dict(os.environ, {"USH_EXECUTION_SCOPE": "true"}):
            repositories = configured_repositories(
                "Aloews/sherlock-scholes-,Aloews/Novel-forge,Aloews/full",
                "Aloews/sherlock-scholes-",
            )
            self.assertEqual(repositories, [USH_REPOSITORY])
            self.assertEqual(USH_PROJECT_ADAPTER.project_id, "universal-service-hub")
            self.assertEqual(USH_PROJECT_ADAPTER.repository, "Aloews/russian-dev-projects")
            self.assertEqual(USH_PROJECT_ADAPTER.base_branch_env, "USH_BASE_BRANCH")
            self.assertEqual(USH_PROJECT_ADAPTER.validation_manifest, "universal-service-hub/Cargo.toml")
            self.assertEqual(allowed_prefixes_for_repo(USH_REPOSITORY), USH_PROJECT_ADAPTER.writable_paths)
            with self.assertRaisesRegex(RuntimeError, "only Aloews/russian-dev-projects"):
                allowed_prefixes_for_repo("Aloews/Novel-forge")

            prefixes = allowed_prefixes_for_repo(USH_REPOSITORY)
            self.assertTrue(safe_path("universal-service-hub/src/main.rs", prefixes))
            self.assertTrue(safe_path("universal-service-hub/rust-migrations/0005.sql", prefixes))
            self.assertTrue(safe_path("universal-service-hub/scripts/test_tenant_schema.sh", prefixes))
            self.assertFalse(safe_path("universal-service-hub/scripts/test_tenant_schema.sh.bak", prefixes))
            self.assertFalse(safe_path("universal-service-hub/scripts/dev-up.sh", prefixes))
            self.assertFalse(safe_path("universal-service-hub/Cargo.toml.evil", prefixes))
            self.assertFalse(safe_path("pages/index.tsx", prefixes))
            self.assertFalse(safe_path("docs/MAP.md", prefixes))
            self.assertFalse(safe_path("universal-service-hub/.env", prefixes))

    def test_sherlock_execution_scope_forces_one_repository_and_only_sherlock_paths(self):
        from worker import (
            SHERLOCK_ALLOWED_PREFIXES,
            SHERLOCK_REPOSITORY,
            allowed_prefixes_for_repo,
            configured_repositories,
        )

        with patch.dict(os.environ, {
            "USH_EXECUTION_SCOPE": "false",
            "SHERLOCK_EXECUTION_SCOPE": "true",
        }):
            repositories = configured_repositories(
                "Aloews/full,Aloews/Novel-forge,Aloews/russian-dev-projects",
                "Aloews/full",
            )
            self.assertEqual(repositories, [SHERLOCK_REPOSITORY])
            self.assertEqual(SHERLOCK_REPOSITORY, "Aloews/sherlock-scholes-")
            self.assertEqual(allowed_prefixes_for_repo(SHERLOCK_REPOSITORY), SHERLOCK_ALLOWED_PREFIXES)
            with self.assertRaisesRegex(RuntimeError, "only Aloews/sherlock-scholes-"):
                allowed_prefixes_for_repo("Aloews/Novel-forge")

            prefixes = allowed_prefixes_for_repo(SHERLOCK_REPOSITORY)
            self.assertTrue(safe_path("src/screens/HomeScreen.tsx", prefixes))
            self.assertTrue(safe_path("services/football-dynasty/src/main.rs", prefixes))
            self.assertFalse(safe_path("services/autonomous-agent/worker.py", prefixes))
            self.assertFalse(safe_path(".github/workflows/deploy.yml", prefixes))
            self.assertFalse(safe_path(".env.production", prefixes))

    def test_worker_constructor_uses_forced_scope_not_first_legacy_repository(self):
        from worker import SHERLOCK_REPOSITORY, Worker

        with patch.dict(os.environ, {
            "USH_EXECUTION_SCOPE": "false",
            "SHERLOCK_EXECUTION_SCOPE": "true",
            "GITHUB_REPOSITORIES": "Aloews/full,Aloews/Novel-forge,Aloews/russian-dev-projects",
            "GITHUB_TOKEN": "test-token",
            "STARIMG_API_KEY": "test-key",
        }):
            with patch.object(Worker, "_preflight"):
                worker = Worker()
            self.assertEqual(worker.repo, SHERLOCK_REPOSITORY)
            self.assertEqual(worker.repo, "Aloews/sherlock-scholes-")
            with patch.dict(os.environ, {
                "USH_EXECUTION_SCOPE": "false",
                "SHERLOCK_EXECUTION_SCOPE": "true",
                "GITHUB_TOKEN": "test-token",
                "STARIMG_API_KEY": "test-key",
            }), patch.object(Worker, "_preflight"):
                with self.assertRaisesRegex(RuntimeError, "Only Aloews/sherlock-scholes-"):
                    Worker(repo="Aloews/Novel-forge")

    def test_execution_scopes_are_mutually_exclusive(self):
        from worker import configured_repositories

        with patch.dict(os.environ, {
            "USH_EXECUTION_SCOPE": "true",
            "SHERLOCK_EXECUTION_SCOPE": "true",
        }):
            with self.assertRaisesRegex(RuntimeError, "mutually exclusive"):
                configured_repositories("Aloews/sherlock-scholes-", "Aloews/sherlock-scholes-")

    def test_reviewer_preflight_accepts_read_only_github_token(self):
        from worker import Worker

        worker = Worker.__new__(Worker)
        worker.repo = "Aloews/sherlock-scholes-"
        worker.token = "read-only-test-token"
        worker.role = "reviewer"
        with patch.dict(os.environ, {
            "USH_EXECUTION_SCOPE": "false",
            "SHERLOCK_EXECUTION_SCOPE": "true",
            "SHERLOCK_BASE_BRANCH": "main",
        }):
            with patch("worker.request_json", side_effect=[
                {"default_branch": "main", "permissions": {"push": False, "pull": True}},
                {"commit": {"sha": "b" * 40}},
            ]) as request:
                worker._preflight()

        self.assertEqual(worker.default_branch, "main")
        self.assertEqual(request.call_count, 2)

    def test_reviewer_preflight_accepts_github_actions_token_when_repo_permissions_are_omitted(self):
        from worker import Worker

        worker = Worker.__new__(Worker)
        worker.repo = "Aloews/sherlock-scholes-"
        worker.token = "github-actions-token"
        worker.role = "reviewer"
        with patch.dict(os.environ, {
            "USH_EXECUTION_SCOPE": "false",
            "SHERLOCK_EXECUTION_SCOPE": "true",
            "SHERLOCK_BASE_BRANCH": "main",
            "GITHUB_ACTIONS": "true",
            "REVIEWER_GITHUB_TOKEN_READ_ONLY": "true",
        }):
            with patch("worker.request_json", side_effect=[
                {"default_branch": "main"},
                {"commit": {"sha": "c" * 40}},
            ]) as request:
                worker._preflight()

        self.assertEqual(worker.default_branch, "main")
        self.assertEqual(request.call_count, 2)

    def test_reviewer_preflight_uses_explicit_actions_scope_over_actor_permissions_metadata(self):
        from worker import Worker

        worker = Worker.__new__(Worker)
        worker.repo = "Aloews/sherlock-scholes-"
        worker.token = "github-actions-token"
        worker.role = "reviewer"
        with patch.dict(os.environ, {
            "USH_EXECUTION_SCOPE": "false",
            "SHERLOCK_EXECUTION_SCOPE": "true",
            "SHERLOCK_BASE_BRANCH": "main",
            "GITHUB_ACTIONS": "true",
            "REVIEWER_GITHUB_TOKEN_READ_ONLY": "true",
        }):
            with patch("worker.request_json", side_effect=[
                {
                    "default_branch": "main",
                    "permissions": {"pull": False, "push": False},
                },
                {"commit": {"sha": "d" * 40}},
            ]) as request:
                worker._preflight()

        self.assertEqual(worker.default_branch, "main")
        self.assertEqual(request.call_count, 2)

    def test_reviewer_preflight_rejects_missing_pull_permission_without_actions_scope(self):
        from worker import Worker

        worker = Worker.__new__(Worker)
        worker.repo = "Aloews/sherlock-scholes-"
        worker.token = "regular-token"
        worker.role = "reviewer"
        with patch.dict(os.environ, {
            "USH_EXECUTION_SCOPE": "false",
            "SHERLOCK_EXECUTION_SCOPE": "true",
            "SHERLOCK_BASE_BRANCH": "main",
            "GITHUB_ACTIONS": "false",
            "REVIEWER_GITHUB_TOKEN_READ_ONLY": "false",
        }):
            with patch("worker.request_json", return_value={
                "default_branch": "main",
                "permissions": {"pull": False, "push": False},
            }):
                with self.assertRaisesRegex(RuntimeError, "lacks the repository permissions"):
                    worker._preflight()

    def test_sherlock_preflight_requires_and_verifies_explicit_base_branch(self):
        from worker import Worker

        worker = Worker.__new__(Worker)
        worker.repo = "Aloews/sherlock-scholes-"
        worker.token = "test-token"
        with patch.dict(os.environ, {
            "USH_EXECUTION_SCOPE": "false",
            "SHERLOCK_EXECUTION_SCOPE": "true",
            "SHERLOCK_BASE_BRANCH": "main",
        }):
            with patch("worker.request_json", side_effect=[
                {"default_branch": "main", "permissions": {"push": True, "pull": True}},
                {"commit": {"sha": "a" * 40}},
            ]) as request:
                worker._preflight()
        self.assertEqual(worker.default_branch, "main")
        self.assertEqual(request.call_count, 2)

    def test_ush_issue_classifier_rejects_unrelated_repo_tasks(self):
        from worker import is_ush_issue

        self.assertTrue(is_ush_issue({
            "title": "P0 durable engineering dispatcher",
            "body": "Implement the Universal Service Hub task runtime.",
            "labels": [],
        }))
        self.assertTrue(is_ush_issue({
            "title": "Engineering task",
            "body": "Unrelated title",
            "labels": [{"name": "project:ush"}],
        }))
        self.assertFalse(is_ush_issue({
            "title": "Update unrelated website",
            "body": "Change a marketing page.",
            "labels": [],
        }))

    def test_ush_preflight_requires_and_verifies_explicit_base_branch(self):
        from worker import Worker

        worker = Worker.__new__(Worker)
        worker.repo = "Aloews/russian-dev-projects"
        worker.token = "test-token"
        with patch.dict(os.environ, {
            "USH_EXECUTION_SCOPE": "true",
            "USH_BASE_BRANCH": "feat/ush-durable-task-dispatcher-bootstrap",
        }):
            with patch("worker.request_json", side_effect=[
                {"permissions": {"push": True, "pull": True}, "default_branch": "main"},
                {"commit": {"sha": "a" * 40}},
            ]) as request:
                worker._preflight()

        self.assertEqual(worker.default_branch, "feat/ush-durable-task-dispatcher-bootstrap")
        self.assertTrue(request.call_args_list[1].args[0].endswith(
            "/branches/feat%2Fush-durable-task-dispatcher-bootstrap"
        ))

    def test_ush_preflight_fails_closed_without_base_branch(self):
        from worker import Worker

        worker = Worker.__new__(Worker)
        worker.repo = "Aloews/russian-dev-projects"
        worker.token = "test-token"
        with patch.dict(os.environ, {"USH_EXECUTION_SCOPE": "true"}, clear=True):
            with patch("worker.request_json", return_value={
                "permissions": {"push": True, "pull": True},
                "default_branch": "main",
            }):
                with self.assertRaisesRegex(RuntimeError, "USH_BASE_BRANCH"):
                    worker._preflight()

    def test_ush_nested_agent_instructions_are_loaded_read_only(self):
        from worker import rank_context

        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            instructions = root / "universal-service-hub" / "AGENTS.md"
            instructions.parent.mkdir(parents=True)
            instructions.write_text("USH_ADAPTER_INSTRUCTIONS_MARKER\n", encoding="utf-8")
            with patch("worker.run_command", return_value="universal-service-hub/AGENTS.md\n"):
                context = rank_context(root, "Implement USH queue", ("universal-service-hub/src/",))
        self.assertIn("USH_ADAPTER_INSTRUCTIONS_MARKER", context)

    def test_subprocess_environment_excludes_all_service_secrets(self):
        with patch.dict(os.environ, {
            "SUPABASE_DB_URL": "postgresql://secret",
            "SUPABASE_ACCESS_TOKEN": "supabase-secret",
            "VERCEL_TOKEN": "vercel-secret",
            "STARIMG_API_KEY": "starimg-secret",
            "GITHUB_TOKEN": "github-secret",
            "M3U_SOURCE_URL": "https://private.example/playlist",
        }, clear=True):
            with patch("worker.subprocess.run") as mocked:
                mocked.return_value = SimpleNamespace(returncode=0, stdout="")
                run_command(["true"], Path("/tmp"))
                child_env = mocked.call_args.kwargs["env"]
                for secret_name in (
                    "SUPABASE_DB_URL", "SUPABASE_ACCESS_TOKEN", "VERCEL_TOKEN",
                    "STARIMG_API_KEY", "GITHUB_TOKEN", "M3U_SOURCE_URL",
                ):
                    self.assertNotIn(secret_name, child_env)
                self.assertEqual(child_env["CARGO_BUILD_JOBS"], "1")
                self.assertEqual(child_env["CARGO_INCREMENTAL"], "0")
                self.assertEqual(child_env["CARGO_PROFILE_DEV_DEBUG"], "0")
                self.assertEqual(child_env["CARGO_PROFILE_TEST_DEBUG"], "0")
                self.assertEqual(child_env["RUSTFLAGS"], "-C debuginfo=0")

    def test_required_file_gate_extracts_variable_number_of_paths(self):
        task = """## Required files — all eight must be present in the same PR
- `services/football-dynasty/migrations/0008_squad_contracts.sql`
- `services/football-dynasty/src/roster.rs`
- `services/football-dynasty/src/lib.rs`
- `services/football-dynasty/src/http.rs`
- `services/football-dynasty/tests/campaign_lifecycle.rs`
- `src/features/football-dynasty/api.ts`
- `src/screens/FootballDynastyScreen.tsx`
- `docs/MAP.md`"""
        required = required_paths_from_task(task)
        self.assertEqual(len(required), 8)
        self.assertEqual(
            missing_required_paths(required, [required[0]]),
            sorted(required[1:]),
        )
        self.assertEqual(
            missing_required_paths(required, [required[0]]),
            sorted(required[1:]),
        )

    def test_required_file_gate_allows_complete_change_set(self):
        required = ["services/football-dynasty/src/roster.rs", "docs/MAP.md"]
        self.assertEqual(missing_required_paths(required, required), [])

    def test_context_excerpt_preserves_file_head_and_tail(self):
        body = "BEGIN\n" + ("x" * 12000) + "\nEND"
        excerpt = context_excerpt(body, limit=200)
        self.assertTrue(excerpt.startswith("BEGIN"))
        self.assertTrue(excerpt.endswith("END"))
        self.assertIn("middle omitted", excerpt)

    def test_rejected_patch_context_contains_exact_current_files(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            target = root / "src" / "example.rs"
            target.parent.mkdir(parents=True)
            target.write_text("pub fn current() {}\n", encoding="utf-8")
            patch = (
                "diff --git a/src/example.rs b/src/example.rs\n"
                "--- a/src/example.rs\n"
                "+++ b/src/example.rs\n"
                "@@ -1 +1 @@\n-old\n+new\n"
            )
            context = patch_file_context(root, patch)
            self.assertIn("EXACT CURRENT FILE CONTENT AFTER RESET: src/example.rs", context)
            self.assertIn("pub fn current() {}", context)

    def test_rejected_patch_context_keeps_middle_of_large_file(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            target = root / "src" / "large.rs"
            target.parent.mkdir(parents=True)
            body = "HEAD\n" + ("x" * 9000) + "\nMIDDLE_ANCHOR\n" + ("y" * 9000) + "\nTAIL\n"
            target.write_text(body, encoding="utf-8")
            patch = (
                "diff --git a/src/large.rs b/src/large.rs\n"
                "--- a/src/large.rs\n+++ b/src/large.rs\n"
                "@@ -1 +1 @@\n-old\n+new\n"
            )
            context = patch_file_context(root, patch)
            self.assertIn("MIDDLE_ANCHOR", context)
            self.assertIn("HEAD", context)
            self.assertIn("TAIL", context)

    def test_rejected_patch_context_prioritizes_required_files(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            for name, marker_text in (
                ("patch.rs", "PATCH_FILE_CONTEXT"),
                ("required.rs", "REQUIRED_FILE_CONTEXT"),
            ):
                target = root / "src" / name
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_text(marker_text + "\n", encoding="utf-8")
            patch = (
                "diff --git a/src/patch.rs b/src/patch.rs\n"
                "--- a/src/patch.rs\n+++ b/src/patch.rs\n"
                "@@ -1 +1 @@\n-old\n+new\n"
            )
            context = patch_file_context(root, patch, extra_paths=["src/required.rs"])
            self.assertLess(context.index("REQUIRED_FILE_CONTEXT"), context.index("PATCH_FILE_CONTEXT"))

    def test_extract_patch_removes_trailing_whitespace_from_added_lines(self):
        patch = (
            "diff --git a/src/example.rs b/src/example.rs\n"
            "--- a/src/example.rs\n+++ b/src/example.rs\n"
            "@@ -1 +1 @@\n-old\n+new value   \n"
        )
        extracted = extract_patch(patch)
        self.assertIn("+new value\n", extracted)
        self.assertNotIn("+new value   ", extracted)

    def test_extract_patch_strips_apply_patch_sentinels(self):
        patch = (
            "*** Begin Patch\n"
            "diff --git a/src/example.ts b/src/example.ts\n"
            "--- a/src/example.ts\n"
            "+++ b/src/example.ts\n"
            "@@ -1 +1 @@\n-old\n+new\n"
            "*** End Patch\n"
        )
        extracted = extract_patch(patch)
        self.assertTrue(extracted.startswith("diff --git a/src/example.ts"))
        self.assertNotIn("*** Begin Patch", extracted)
        self.assertNotIn("*** End Patch", extracted)

    def test_accepts_simple_patch(self):
        patch = (
            "diff --git a/src/example.ts b/src/example.ts\n"
            "index 1234567..7654321 100644\n"
            "--- a/src/example.ts\n"
            "+++ b/src/example.ts\n"
            "@@ -1 +1 @@\n-old\n+new\n"
        )
        self.assertEqual(extract_patch(patch), patch)

    def test_rejects_workflow_patch(self):
        patch = (
            "diff --git a/.github/workflows/ci.yml b/.github/workflows/ci.yml\n"
            "--- a/.github/workflows/ci.yml\n+++ b/.github/workflows/ci.yml\n"
            "@@ -1 +1 @@\n-a\n+b\n"
        )
        with self.assertRaises(RuntimeError):
            extract_patch(patch)

    def test_rejects_deletion(self):
        patch = (
            "diff --git a/src/example.ts b/src/example.ts\n"
            "--- a/src/example.ts\n+++ /dev/null\n"
            "@@ -1 +0,0 @@\n-old\n"
        )
        with self.assertRaises(RuntimeError):
            extract_patch(patch)


    def test_repository_scoped_path_policies(self):
        from worker import allowed_prefixes_for_repo

        self.assertTrue(safe_path("api/management-webhook.ts",
                                  allowed_prefixes_for_repo("Aloews/sherlock-ai-bot")))
        self.assertTrue(safe_path("src/features/stream/player.ts",
                                  allowed_prefixes_for_repo("Aloews/sherlock-tv")))
        self.assertTrue(safe_path("pages/README-Game.md",
                                  allowed_prefixes_for_repo("Aloews/russian-dev-projects")))
        aurel_paths = allowed_prefixes_for_repo("Aloews/full")
        self.assertTrue(safe_path("app/page.tsx", aurel_paths))
        self.assertTrue(safe_path("services/platform-api/src/elite_estate_api.rs", aurel_paths))
        self.assertTrue(safe_path("services/platform-api/Cargo.toml", aurel_paths))
        self.assertTrue(safe_path("services/platform-api/migrations/0002_auth.sql", aurel_paths))
        self.assertTrue(safe_path("docs/MAP.md", aurel_paths))
        self.assertFalse(safe_path(".github/workflows/ci.yml", aurel_paths))
        self.assertFalse(safe_path(".env.production", aurel_paths))
        self.assertFalse(safe_path("services/autonomous-agent/worker.py", aurel_paths))
        self.assertFalse(safe_path("services/autonomous-agent/worker.py",
                                   allowed_prefixes_for_repo("Aloews/full")))
        self.assertFalse(safe_path("api/management-webhook.ts",
                                   allowed_prefixes_for_repo("Aloews/sherlock-scholes-")))
        self.assertFalse(safe_path("package.json",
                                   allowed_prefixes_for_repo("Aloews/Novel-forge")))

    def test_repository_specific_paths_survive_final_policy(self):
        from worker import allowed_prefixes_for_repo

        self.assertTrue(safe_path(
            "api/management-webhook.ts",
            allowed_prefixes_for_repo("Aloews/sherlock-ai-bot"),
        ))
        self.assertTrue(safe_path(
            "pages/index.tsx",
            allowed_prefixes_for_repo("Aloews/russian-dev-projects"),
        ))
        self.assertFalse(safe_path(
            "api/management-webhook.ts",
            allowed_prefixes_for_repo("Aloews/sherlock-scholes-"),
        ))

    def test_issue_title_and_description_are_included_in_task(self):
        task = compose_issue_task(
            {"title": "Fix player card", "body": "The card shows the wrong season total."},
            "Implement the issue and add tests",
        )
        self.assertIn("Owner command: Implement the issue and add tests", task)
        self.assertIn("Issue title: Fix player card", task)
        self.assertIn("wrong season total", task)

    def test_issue_description_is_bounded(self):
        task = compose_issue_task({"body": "x" * 20000}, "Fix")
        self.assertLess(len(task), 8100)

    def test_reviewer_since_cutoff_ignores_older_pull_requests(self):
        from worker import is_after_review_since

        cutoff = "2026-11-19T10:09:30Z"
        self.assertFalse(is_after_review_since(
            {"created_at": "2026-11-18T22:00:00Z"}, cutoff
        ))
        self.assertTrue(is_after_review_since(
            {"created_at": "2026-11-19T10:09:31Z"}, cutoff
        ))
        self.assertFalse(is_after_review_since({}, cutoff))
        self.assertTrue(is_after_review_since({}, ""))

    def test_worker_uses_repository_default_branch(self):
        from worker import Worker

        worker = Worker.__new__(Worker)
        worker.repo = "Aloews/example"
        worker.owner = "Aloews"
        worker.default_branch = "trunk"
        worker.token = "test-token"
        with patch("worker.request_json", side_effect=[
            [], {"html_url": "https://github.com/Aloews/example/pull/7", "draft": True},
        ]) as request:
            result = worker._create_pr(7, 99, "ai/task-7-99", "https://github.com/Aloews/example/issues/7#issuecomment-99")
        self.assertTrue(result["html_url"].endswith("/pull/7"))
        self.assertTrue(request.call_args_list[1].args[3]["draft"])
        self.assertEqual(request.call_args_list[1].args[0], "https://api.github.com/repos/Aloews/example/pulls")
        self.assertEqual(request.call_args_list[1].args[3]["base"], "trunk")

    def test_unknown_repository_is_not_allowed(self):
        from worker import allowed_prefixes_for_repo

        with self.assertRaises(RuntimeError):
            allowed_prefixes_for_repo("Aloews/not-on-the-allowlist")

    def test_starimg_completion_uses_five_minute_read_timeout(self):
        with patch("worker.urllib.request.urlopen") as urlopen:
            urlopen.return_value.__enter__.return_value.read.return_value = b'{"ok":true}'
            self.assertEqual(
                starimg_request("https://ai.starimg.ru/v1", "test-key", "/chat/completions", {"model": "test"}),
                {"ok": True},
            )
        self.assertEqual(urlopen.call_args.kwargs["timeout"], 300)

    def test_starimg_streaming_completion_collects_sse_deltas_and_usage(self):
        events = [
            {"choices": [{"delta": {"content": "diff --git "}}]},
            {"choices": [{"delta": {"content": "a/src/a.ts b/src/a.ts\n"}}]},
            {"choices": [], "usage": {"prompt_tokens": 12, "completion_tokens": 8}},
        ]
        payload = b"".join(
            ("data: " + json.dumps(event) + "\n\n").encode("utf-8")
            for event in events
        ) + b"data: [DONE]\n\n"
        with patch("worker.urllib.request.urlopen", return_value=io.BytesIO(payload)) as urlopen:
            result = starimg_stream_completion(
                "https://ai.starimg.ru/v1", "test-key",
                {"model": "test-model", "messages": []},
            )
        self.assertEqual(result["choices"][0]["message"]["content"],
                         "diff --git a/src/a.ts b/src/a.ts\n")
        self.assertEqual(result["usage"]["completion_tokens"], 8)
        self.assertTrue(urlopen.call_args.kwargs["timeout"] >= 180)

    def test_starimg_anthropic_streaming_completion_collects_text_and_usage(self):
        events = [
            {"type": "message_start", "message": {"usage": {"input_tokens": 12, "output_tokens": 0}}},
            {"type": "content_block_delta", "delta": {"type": "text_delta", "text": "diff --git "}},
            {"type": "content_block_delta", "delta": {"type": "text_delta", "text": "a/src/a.ts b/src/a.ts\n"}},
            {"type": "message_delta", "usage": {"output_tokens": 8}},
            {"type": "message_stop"},
        ]
        payload = b"".join(
            ("event: " + event["type"] + "\ndata: " + json.dumps(event) + "\n\n").encode("utf-8")
            for event in events
        )
        with patch("worker.urllib.request.urlopen", return_value=io.BytesIO(payload)) as urlopen:
            result = starimg_anthropic_stream_completion(
                "https://ai.starimg.ru/v1", "test-key",
                {"model": "claude-opus-5", "messages": []},
            )
        self.assertEqual(
            result["choices"][0]["message"]["content"],
            "diff --git a/src/a.ts b/src/a.ts\n",
        )
        self.assertEqual(result["usage"]["input_tokens"], 12)
        self.assertEqual(result["usage"]["output_tokens"], 8)
        request = urlopen.call_args.args[0]
        self.assertTrue(request.full_url.endswith("/v1/messages"))
        self.assertEqual(request.get_header("X-api-key"), "test-key")
        self.assertEqual(request.get_header("Anthropic-version"), "2023-06-01")

    def test_starimg_anthropic_completion_accepts_json_message_fallback(self):
        document = {
            "type": "message",
            "content": [{"type": "text", "text": "diff --git a/src/a.rs b/src/a.rs\n"}],
            "usage": {"input_tokens": 21, "output_tokens": 13},
        }
        payload = json.dumps(document).encode("utf-8")
        with patch("worker.urllib.request.urlopen", return_value=io.BytesIO(payload)) as urlopen:
            result = starimg_anthropic_stream_completion(
                "https://ai.starimg.ru/v1", "test-key",
                {"model": "claude-fable-5-2", "messages": [], "stream": False},
            )
        self.assertEqual(
            result["choices"][0]["message"]["content"],
            "diff --git a/src/a.rs b/src/a.rs\n",
        )
        self.assertEqual(result["usage"]["output_tokens"], 13)
        request = urlopen.call_args.args[0]
        self.assertEqual(json.loads(request.data)["stream"], False)
        self.assertEqual(request.get_header("Accept"), "application/json")

    def test_starimg_anthropic_completion_accepts_text_block_start(self):
        events = [
            {"type": "content_block_start", "content_block": {"type": "text", "text": "diff --git "}},
            {"type": "content_block_delta", "delta": {"type": "text_delta", "text": "a/src/a.rs b/src/a.rs\n"}},
            {"type": "message_stop"},
        ]
        payload = b"".join(
            ("event: " + event["type"] + "\ndata: " + json.dumps(event) + "\n\n").encode("utf-8")
            for event in events
        )
        with patch("worker.urllib.request.urlopen", return_value=io.BytesIO(payload)):
            result = starimg_anthropic_stream_completion(
                "https://ai.starimg.ru/v1", "test-key",
                {"model": "claude-fable-5-2", "messages": []},
            )
        self.assertEqual(
            result["choices"][0]["message"]["content"],
            "diff --git a/src/a.rs b/src/a.rs\n",
        )

    def test_anthropic_empty_text_diagnostic_includes_http_status_and_body_metadata(self):
        events = [
            {"type": "message_start", "message": {"usage": {"input_tokens": 12}}},
            {"type": "content_block_start", "content_block": {"type": "thinking"}},
            {
                "type": "message_delta",
                "delta": {"stop_reason": "end_turn"},
                "usage": {"output_tokens": 0},
            },
            {"type": "message_stop"},
        ]
        payload = b"".join(
            ("event: " + event["type"] + "\ndata: " + json.dumps(event) + "\n\n").encode("utf-8")
            for event in events
        )

        class DiagnosticResponse(io.BytesIO):
            status = 200
            headers = {
                "content-type": "text/event-stream",
                "request-id": "req-no-text-001",
            }

        with patch(
            "worker.urllib.request.urlopen",
            return_value=DiagnosticResponse(payload),
        ):
            with self.assertRaises(RuntimeError) as raised:
                starimg_anthropic_stream_completion(
                    "https://ai.starimg.ru/v1",
                    "test-key",
                    {"model": "claude-fable-5-2", "messages": []},
                )

        message = str(raised.exception)
        self.assertIn("HTTP 200", message)
        self.assertIn("req-no-text-001", message)
        self.assertIn("thinking", message)
        self.assertIn("end_turn", message)
        self.assertIn("body_bytes=", message)

    def test_anthropic_sse_response_stops_at_message_stop_even_for_json_mode(self):
        events = [
            {"type": "message_start", "message": {"usage": {"input_tokens": 8}}},
            {"type": "content_block_start", "content_block": {"type": "text"}},
            {"type": "content_block_delta", "delta": {"type": "text_delta", "text": "OK"}},
            {"type": "message_delta", "delta": {"stop_reason": "end_turn"}, "usage": {"output_tokens": 1}},
            {"type": "message_stop"},
            {"type": "provider_tail", "text": "must not be read"},
        ]
        payload = b"".join(
            ("event: " + event["type"] + "\ndata: " + json.dumps(event) + "\n\n").encode("utf-8")
            for event in events
        )

        class SseResponse(io.BytesIO):
            status = 200
            headers = {
                "content-type": "text/event-stream",
                "request-id": "req-json-mode-sse",
            }

            def read(self, *args, **kwargs):
                raise AssertionError("SSE response must stop on message_stop, not read to EOF")

        with patch(
            "worker.urllib.request.urlopen",
            return_value=SseResponse(payload),
        ) as urlopen:
            result = starimg_anthropic_stream_completion(
                "https://ai.starimg.ru/v1",
                "test-key",
                {"model": "claude-fable-5-2", "stream": False, "messages": []},
            )

        self.assertEqual(result["choices"][0]["message"]["content"], "OK")
        request = urlopen.call_args.args[0]
        self.assertEqual(json.loads(request.data)["stream"], False)
        self.assertEqual(request.get_header("Accept"), "application/json")

    def test_anthropic_http_error_diagnostic_includes_status_and_body(self):
        error = urllib.error.HTTPError(
            "https://ai.starimg.ru/v1/messages",
            429,
            "Too Many Requests",
            {"content-type": "application/json", "x-request-id": "req-limit-429"},
            io.BytesIO(b'{"error":{"type":"rate_limit_error","message":"rate limit"}}'),
        )
        with patch("worker.urllib.request.urlopen", side_effect=error):
            with self.assertRaises(RuntimeError) as raised:
                starimg_anthropic_stream_completion(
                    "https://ai.starimg.ru/v1",
                    "test-key",
                    {"model": "claude-fable-5-2", "messages": []},
                )

        message = str(raised.exception)
        self.assertIn("HTTP 429", message)
        self.assertIn("req-limit-429", message)
        self.assertIn("rate limit", message)

    def test_single_file_extractor_accepts_apply_patch_add_file(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            answer = (
                "*** Begin Patch\n"
                "*** Add File: src/roster.rs\n"
                "+pub fn roster() -> usize { 23 }\n"
                "*** End Patch"
            )
            patch = extract_single_file_patch(answer, "src/roster.rs", root)
            self.assertIn("new file mode 100644", patch)
            self.assertIn("+pub fn roster() -> usize { 23 }", patch)

    def test_single_file_extractor_accepts_apply_patch_update_file(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            target = root / "src" / "lib.rs"
            target.parent.mkdir(parents=True)
            target.write_text("pub mod api;\npub mod state;\n", encoding="utf-8")
            answer = (
                "*** Begin Patch\n"
                "*** Update File: src/lib.rs\n"
                "@@\n"
                " pub mod api;\n"
                "+pub mod roster;\n"
                " pub mod state;\n"
                "*** End Patch"
            )
            patch = extract_single_file_patch(answer, "src/lib.rs", root)
            self.assertIn("+pub mod roster;", patch)

    def test_single_file_extractor_builds_patch_from_complete_new_file_code_block(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            answer = "Here is the file:\n```rust\npub fn roster() -> usize { 23 }\n```"
            patch = extract_single_file_patch(answer, "services/football-dynasty/src/roster.rs", root)
            self.assertIn("new file mode 100644", patch)
            self.assertIn("+pub fn roster() -> usize { 23 }", patch)

    def test_single_file_extractor_builds_patch_from_complete_existing_file(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            target = root / "src" / "lib.rs"
            target.parent.mkdir(parents=True)
            target.write_text("pub mod api;\npub mod state;\n", encoding="utf-8")
            answer = "Updated file:\n```rust\npub mod api;\npub mod roster;\npub mod state;\n```"
            patch = extract_single_file_patch(answer, "src/lib.rs", root)
            self.assertIn("+pub mod roster;", patch)

    def test_extract_patch_accepts_exact_single_file_scope(self):
        patch = (
            "diff --git a/services/football-dynasty/src/lib.rs b/services/football-dynasty/src/lib.rs\n"
            "--- a/services/football-dynasty/src/lib.rs\n"
            "+++ b/services/football-dynasty/src/lib.rs\n"
            "@@ -1 +1,2 @@\n pub mod api;\n+pub mod roster;\n"
        )
        extracted = extract_patch(patch, ("services/football-dynasty/src/lib.rs",))
        self.assertIn("+pub mod roster;", extracted)

    def test_extract_patch_rejects_a_second_required_file_in_single_file_scope(self):
        patch = (
            "diff --git a/docs/MAP.md b/docs/MAP.md\n"
            "--- a/docs/MAP.md\n+++ b/docs/MAP.md\n"
            "@@ -1 +1 @@\n-old\n+new\n"
        )
        with self.assertRaises(RuntimeError):
            extract_patch(patch, ("services/football-dynasty/src/lib.rs",))

    def test_ask_starimg_uses_anthropic_messages_for_claude_models(self):
        from worker import ask_starimg

        with patch("worker.starimg_anthropic_stream_completion", return_value={
            "choices": [{"message": {"content": "diff --git a/src/a.ts b/src/a.ts\n"}}],
            "usage": {"input_tokens": 10, "output_tokens": 5},
        }) as completion:
            answer, usage = ask_starimg(
                "https://ai.starimg.ru/v1", "test-key", "claude-opus-5",
                "Implement task", 394, "repo context", ("src/",),
            )
        self.assertTrue(answer.startswith("diff --git"))
        self.assertEqual(usage["output_tokens"], 5)
        payload = completion.call_args.args[2]
        self.assertEqual(payload["model"], "claude-opus-5")
        self.assertNotIn("temperature", payload)
        self.assertNotIn("top_p", payload)
        self.assertNotIn("top_k", payload)
        self.assertIn("system", payload)
        self.assertEqual(payload["messages"][0]["role"], "user")
        self.assertTrue(completion.call_args.args[0].endswith("/v1"))

    def test_fable_52_request_omits_sampling_parameters(self):
        from worker import ask_starimg

        with patch("worker.starimg_anthropic_stream_completion", return_value={
            "choices": [{"message": {"content": "diff --git a/src/a.ts b/src/a.ts\n"}}],
            "usage": {},
        }) as completion:
            ask_starimg(
                "https://ai.starimg.ru/v1", "test-key", "claude-fable-5-2",
                "Implement task", 394, "repo context", ("src/",),
            )
        payload = completion.call_args.args[2]
        self.assertEqual(payload["model"], "claude-fable-5-2")
        self.assertNotIn("temperature", payload)
        self.assertNotIn("top_p", payload)
        self.assertNotIn("top_k", payload)
        self.assertEqual(payload["stream"], False)
        self.assertEqual(payload["thinking"], {"type": "adaptive", "display": "summarized"})
        self.assertEqual(payload["output_config"], {"effort": "medium"})

    def test_single_file_prompt_requests_complete_content_for_new_target(self):
        from worker import ask_starimg

        with patch("worker.starimg_anthropic_stream_completion", return_value={
            "choices": [{"message": {"content": "```rust\npub mod roster;\n```"}}],
            "usage": {"input_tokens": 10, "output_tokens": 5},
        }) as completion:
            ask_starimg(
                "https://ai.starimg.ru/v1",
                "test-key",
                "claude-fable-5-2",
                "IMPLEMENTATION UNIT: modify exactly this one required path: "
                "services/football-dynasty/src/roster.rs",
                394,
                "--- REQUIRED NEW FILE (does not exist yet): services/football-dynasty/src/roster.rs ---",
                ("services/football-dynasty/src/roster.rs",),
            )

        payload = completion.call_args.args[2]
        self.assertIn("complete file contents", payload["system"])
        self.assertIn("one fenced code block", payload["system"])
        self.assertIn("complete file contents", payload["messages"][0]["content"])
        self.assertNotIn("unified git diff only", payload["messages"][0]["content"])

    def test_extract_append_block_accepts_focused_rust_tests(self):
        from worker import extract_append_block

        answer = """#[tokio::test]
async fn new_roster_contract_is_idempotent() {
    assert!(true);
}
"""
        self.assertIn("new_roster_contract_is_idempotent", extract_append_block(
            answer, "services/football-dynasty/tests/campaign_lifecycle.rs"
        ))

    def test_extract_append_block_rejects_full_file_rewrites(self):
        from worker import extract_append_block

        answer = """struct FixedVerifier(i64);

async fn response_json(response: axum::response::Response) {}
#[tokio::test]
async fn another_test() {}
"""
        with self.assertRaisesRegex(RuntimeError, "reproduce existing test helpers"):
            extract_append_block(answer, "services/football-dynasty/tests/campaign_lifecycle.rs")

    def test_ask_starimg_full_file_append_mode_requests_only_new_test_items(self):
        from worker import ask_starimg_full_file

        snippet = "#[tokio::test]\nasync fn focused_test() {}"
        with patch("worker.starimg_anthropic_stream_completion", return_value={
            "choices": [{"message": {"content": snippet}}],
            "usage": {"input_tokens": 20, "output_tokens": 10},
        }) as completion:
            answer, usage = ask_starimg_full_file(
                "https://ai.starimg.ru/v1",
                "test-key",
                "claude-fable-5-1",
                "Add missing roster regression tests",
                394,
                "services/football-dynasty/tests/campaign_lifecycle.rs",
                "use std::sync::Arc;\n",
                "roster module context",
                output_mode="append",
                max_tokens=5000,
            )

        payload = completion.call_args.args[2]
        self.assertIn("append-only block", payload["system"])
        self.assertIn("Do not repeat existing imports", payload["system"])
        self.assertIn("append only", payload["messages"][0]["content"].lower())
        self.assertEqual(payload["max_tokens"], 5000)
        self.assertEqual(answer, snippet)
        self.assertEqual(usage["output_tokens"], 10)

    def test_worker_append_rust_tests_preserves_existing_file_and_appends(self):
        from worker import Worker

        worker = Worker.__new__(Worker)
        worker.starimg_base = "https://ai.starimg.ru/v1"
        worker.starimg_key = "test-key"
        worker.model = "claude-fable-5-1"
        worker.models = ["claude-fable-5-1"]
        target_path = "services/football-dynasty/tests/campaign_lifecycle.rs"
        original = "use std::sync::Arc;\n\nasync fn existing_helper() {}\n"
        append_block = "#[tokio::test]\nasync fn appended_regression_test() {}\n"

        def fake_run(command, cwd, **kwargs):
            if command == ["git", "diff", "--name-only"]:
                return target_path
            if command == ["git", "ls-files", "--others", "--exclude-standard"]:
                return ""
            return ""

        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            target = root / target_path
            target.parent.mkdir(parents=True)
            target.write_text(original, encoding="utf-8")
            usage_records = []
            with (
                patch("worker.ask_starimg_full_file", return_value=(append_block, {"output_tokens": 50})),
                patch("worker.run_command", side_effect=fake_run),
                patch.object(worker, "_validate") as validate,
            ):
                worker._implement_append_rust_tests(
                    root, target_path, "task", 394, "context", 6860303413, usage_records
                )

            updated = target.read_text(encoding="utf-8")
            self.assertTrue(updated.startswith(original.rstrip() + "\n\n"))
            self.assertIn("appended_regression_test", updated)
            self.assertIn("existing_helper", updated)
            validate.assert_called_once_with(root, [target_path])
            self.assertEqual(len(usage_records), 1)

    def test_worker_marker_check_fetches_latest_issue_comments(self):
        from worker import Worker

        worker = Worker.__new__(Worker)
        worker.repo = "Aloews/sherlock-scholes-"
        worker.token = "test-token"
        marker = "<!-- sherlock-agent-failure:6860748454 -->"
        with patch("worker.request_json", return_value=[{"body": marker}]) as request:
            self.assertTrue(worker._has_marker(394, 6860748454))

        request_url = request.call_args.args[0]
        self.assertIn("sort=created&direction=desc", request_url)

    def test_starimg_model_catalog_selects_coding_model_without_completion(self):
        from worker import choose_model

        with patch("worker.starimg_request", return_value={
            "data": [{"id": "general-chat"}, {"id": "qwen3-coder-plus"}]
        }) as request:
            self.assertEqual(
                choose_model("https://ai.starimg.ru/v1", "test-key"),
                "qwen3-coder-plus",
            )
        request.assert_called_once_with(
            "https://ai.starimg.ru/v1", "test-key", "/models", timeout=30
        )

    def test_starimg_prefers_claude_sonnet_over_general_gpt_model(self):
        from worker import choose_model

        with patch("worker.starimg_request", return_value={
            "data": [{"id": "gpt-6-luna"}, {"id": "claude-sonnet-5.5"}]
        }):
            self.assertEqual(
                choose_model("https://ai.starimg.ru/v1", "test-key"),
                "claude-sonnet-5.5",
            )

    def test_starimg_explicit_model_must_exist_in_catalog(self):
        from worker import choose_model

        with patch.dict(os.environ, {"STARIMG_MODEL": "unknown-model"}):
            with patch("worker.starimg_request", return_value={
                "data": [{"id": "qwen3-coder-plus"}]
            }):
                with self.assertRaises(RuntimeError):
                    choose_model("https://ai.starimg.ru/v1", "test-key")


    def test_starimg_router_rotates_validated_fallback_models_and_strategies(self):
        from worker import (
            choose_model_candidates,
            model_for_attempt,
            retry_strategy_for_attempt,
        )

        catalog = {"data": [
            {"id": "qwen3-coder-plus"},
            {"id": "deepseek-coder-v2"},
            {"id": "claude-sonnet-5.5"},
            {"id": "other-coder"},
        ]}
        with patch.dict(os.environ, {
            "STARIMG_MODEL": "qwen3-coder-plus",
            "STARIMG_FALLBACK_MODELS": "deepseek-coder-v2,claude-sonnet-5.5",
        }):
            with patch("worker.starimg_request", return_value=catalog):
                candidates = choose_model_candidates("https://ai.starimg.ru/v1", "test-key")

        self.assertEqual(candidates, [
            "qwen3-coder-plus", "deepseek-coder-v2", "claude-sonnet-5.5", "other-coder"
        ])
        self.assertEqual(model_for_attempt(candidates, 1), "qwen3-coder-plus")
        self.assertEqual(model_for_attempt(candidates, 2), "deepseek-coder-v2")
        self.assertEqual(model_for_attempt(candidates, 3), "claude-sonnet-5.5")
        self.assertNotEqual(retry_strategy_for_attempt(1), retry_strategy_for_attempt(2))
        self.assertNotEqual(retry_strategy_for_attempt(2), retry_strategy_for_attempt(3))

    def test_starimg_router_uses_role_specific_model_order(self):
        from worker import choose_model_candidates

        catalog = {"data": [
            {"id": "qwen3-coder"},
            {"id": "claude-sonnet-5.5"},
            {"id": "deepseek-coder"},
        ]}
        with patch.dict(os.environ, {
            "STARIMG_MODEL": "qwen3-coder",
            "STARIMG_FALLBACK_MODELS": "deepseek-coder",
            "STARIMG_MODEL_REVIEWER": "claude-sonnet-5.5",
            "STARIMG_FALLBACK_MODELS_REVIEWER": "qwen3-coder",
        }):
            with patch("worker.starimg_request", return_value=catalog):
                candidates = choose_model_candidates(
                    "https://ai.starimg.ru/v1", "test-key", role="reviewer"
                )
        self.assertEqual(candidates[0:2], ["claude-sonnet-5.5", "qwen3-coder"])

    def test_starimg_router_rejects_unavailable_fallback_model(self):
        from worker import choose_model_candidates

        with patch.dict(os.environ, {
            "STARIMG_MODEL": "qwen3-coder-plus",
            "STARIMG_FALLBACK_MODELS": "missing-model",
        }):
            with patch("worker.starimg_request", return_value={
                "data": [{"id": "qwen3-coder-plus"}]
            }):
                with self.assertRaisesRegex(RuntimeError, "absent from the authenticated catalog"):
                    choose_model_candidates("https://ai.starimg.ru/v1", "test-key")

    def test_reviewer_starts_without_starimg_credentials(self):
        from worker import Worker

        with patch.dict(os.environ, {
            "AGENT_ROLE": "reviewer",
            "GITHUB_TOKEN": "test-token",
            "GITHUB_REPOSITORY": "Aloews/sherlock-scholes-",
        }, clear=True):
            with patch.object(Worker, "_preflight"):
                worker = Worker()

        self.assertEqual(worker.role, "reviewer")
        self.assertEqual(worker.starimg_key, "")

    def test_reviewer_does_not_query_model_provider_when_queue_is_empty(self):
        from worker import Worker

        worker = Worker.__new__(Worker)
        worker.repo = "Aloews/sherlock-scholes-"
        worker.token = "test-token"
        with patch("worker.request_json", return_value=[]) as request:
            with patch("worker.choose_model_candidates") as discover_model:
                self.assertFalse(worker.review_pending_prs())

        request.assert_called_once()
        discover_model.assert_not_called()

    def test_reviewer_contains_model_catalog_failure(self):
        from worker import Worker

        worker = Worker.__new__(Worker)
        worker.model = None
        worker.models = []
        worker.starimg_key = "test-key"
        worker.starimg_base = "https://ai.starimg.ru/v1"
        with patch(
            "worker.choose_model_candidates",
            side_effect=RuntimeError("Starimg returned HTTP 402"),
        ):
            self.assertFalse(worker._ensure_reviewer_model())

        self.assertIsNone(worker.model)
        self.assertEqual(worker.models, [])

    def test_local_ollama_reviewer_uses_json_mode_and_reports_usage(self):
        from worker import ollama_chat_completion

        response = {
            "message": {"content": '{"verdict":"approve","summary":"Looks good","findings":[]}'},
            "prompt_eval_count": 120,
            "eval_count": 45,
        }
        with patch("worker.ollama_request_json", return_value=response) as request:
            answer, usage = ollama_chat_completion(
                "http://127.0.0.1:11434", "qwen2.5-coder:3b",
                "system prompt", "review this diff",
            )

        self.assertIn('"verdict":"approve"', answer)
        self.assertEqual(usage["total_tokens"], 165)
        url, payload = request.call_args.args
        self.assertEqual(url, "http://127.0.0.1:11434/api/chat")
        self.assertEqual(payload["format"], "json")
        self.assertFalse(payload["stream"])
        self.assertEqual(payload["model"], "qwen2.5-coder:3b")

    def test_reviewer_prefers_local_qwen_without_starimg(self):
        from worker import Worker

        worker = Worker.__new__(Worker)
        worker.model = None
        worker.models = []
        worker.reviewer_provider = None
        worker.reviewer_base_url = ""
        worker.reviewer_api_key = ""
        with patch.dict(os.environ, {
            "REVIEWER_PROVIDER": "ollama",
            "OLLAMA_BASE_URL": "http://127.0.0.1:11434",
            "OLLAMA_MODEL": "qwen2.5-coder:3b",
        }, clear=True):
            with patch("worker.ollama_request_json", return_value={
                "models": [{"name": "qwen2.5-coder:3b"}]
            }):
                self.assertTrue(worker._ensure_reviewer_model())

        self.assertEqual(worker.reviewer_provider, "ollama")
        self.assertEqual(worker.model, "qwen2.5-coder:3b")
        self.assertEqual(worker.reviewer_api_key, "")

    def test_reviewer_auto_falls_back_to_gemini_when_local_qwen_is_unavailable(self):
        from worker import Worker

        worker = Worker.__new__(Worker)
        worker.model = None
        worker.models = []
        worker.reviewer_provider = None
        worker.reviewer_base_url = ""
        worker.reviewer_api_key = ""
        with patch.dict(os.environ, {
            "REVIEWER_PROVIDER": "auto",
            "OLLAMA_BASE_URL": "http://127.0.0.1:11434",
            "GEMINI_API_KEY": "test-gemini-key",
            "GEMINI_MODEL": "gemini-3.8-flash",
        }, clear=True):
            with patch("worker.ollama_request_json", side_effect=RuntimeError("Ollama is unreachable")):
                self.assertTrue(worker._ensure_reviewer_model())

        self.assertEqual(worker.reviewer_provider, "gemini")
        self.assertEqual(worker.model, "gemini-3.8-flash")
        self.assertEqual(worker.reviewer_api_key, "test-gemini-key")

    def test_gemini_reviewer_uses_openai_compatible_endpoint(self):
        from worker import gemini_chat_completion

        response = {
            "choices": [{"message": {"content": '{"verdict":"revise","summary":"Needs work","findings":[]}'}}],
            "usage": {"prompt_tokens": 40, "completion_tokens": 20},
        }
        with patch("worker.provider_request_json", return_value=response) as request:
            answer, usage = gemini_chat_completion(
                "test-gemini-key", "gemini-3.8-flash", "system", "review",
            )

        self.assertIn('"verdict":"revise"', answer)
        self.assertEqual(usage["prompt_tokens"], 40)
        self.assertEqual(request.call_args.args[0],
            "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions")
        self.assertEqual(request.call_args.args[1], "test-gemini-key")
        self.assertEqual(request.call_args.kwargs["method"], "POST")

    def test_rust_changes_run_stable_edition_2024_rustfmt_check(self):
        from worker import Worker

        worker = Worker.__new__(Worker)
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            manifest = root / "services" / "football-dynasty" / "Cargo.toml"
            manifest.parent.mkdir(parents=True)
            manifest.write_text('[package]\nname = "fixture"\nedition = "2024"\n', encoding="utf-8")
            with patch("worker.run_command") as command:
                worker._validate(
                    root,
                    ["services/football-dynasty/src/roster.rs", "docs/MAP.md"],
                )
            calls = command.call_args_list
            self.assertEqual(len(calls), 2)
            self.assertEqual(calls[0].args[0], [
                "rustfmt", "--edition", "2024", "services/football-dynasty/src/roster.rs"
            ])
            self.assertEqual(calls[1].args[0], [
                "rustfmt", "--check", "--edition", "2024", "services/football-dynasty/src/roster.rs"
            ])
            self.assertTrue(all(call.kwargs["timeout"] == 300 for call in calls))

    def test_full_rust_validation_uses_compile_only_without_test_database_url(self):
        from worker import Worker

        worker = Worker.__new__(Worker)
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            manifest = root / "services" / "football-dynasty" / "Cargo.toml"
            manifest.parent.mkdir(parents=True)
            manifest.write_text('[package]\nname = "fixture"\nedition = "2024"\n', encoding="utf-8")
            with patch.dict(os.environ, {}, clear=True), patch("worker.run_command") as command:
                worker._validate(
                    root,
                    ["services/football-dynasty/migrations/0005_squad_contracts.sql"],
                    full=True,
                )

        calls = command.call_args_list
        self.assertEqual(len(calls), 3)
        self.assertEqual(calls[0].args[0], [
            "cargo", "fmt", "--manifest-path", "services/football-dynasty/Cargo.toml", "--", "--check"
        ])
        self.assertEqual(calls[1].args[0], [
            "cargo", "clippy", "--manifest-path", "services/football-dynasty/Cargo.toml",
            "--all-targets", "--", "-D", "warnings"
        ])
        self.assertEqual(calls[1].kwargs["extra_env"], {"DATABASE_URL": "postgresql://localhost:5432/sherlock_test"})
        self.assertEqual(calls[2].args[0], [
            "cargo", "test", "--manifest-path", "services/football-dynasty/Cargo.toml",
            "--all-targets", "--no-run"
        ])
        self.assertEqual(calls[2].kwargs["extra_env"], {"DATABASE_URL": "postgresql://localhost:5432/sherlock_test"})

    def test_full_rust_validation_runs_cargo_checks_with_only_disposable_database_url(self):
        from worker import Worker

        worker = Worker.__new__(Worker)
        test_database_url = "postgresql://test-user:test-password@ep-test.example/neondb?sslmode=require"
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            manifest = root / "services" / "football-dynasty" / "Cargo.toml"
            manifest.parent.mkdir(parents=True)
            manifest.write_text('[package]\nname = "fixture"\nedition = "2024"\n', encoding="utf-8")
            with patch.dict(os.environ, {
                "TEST_DATABASE_URL": test_database_url,
                "TEST_DATABASE_DISPOSABLE": "true",
                "SUPABASE_DB_URL": "postgresql://production-secret",
            }, clear=True), patch("worker.run_command") as command:
                worker._validate(
                    root,
                    ["services/football-dynasty/migrations/0005_squad_contracts.sql", "docs/MAP.md"],
                    full=True,
                )

        calls = command.call_args_list
        self.assertEqual(len(calls), 3)
        self.assertEqual(calls[0].args[0], [
            "cargo", "fmt", "--manifest-path", "services/football-dynasty/Cargo.toml", "--", "--check"
        ])
        self.assertEqual(calls[1].args[0], [
            "cargo", "clippy", "--manifest-path", "services/football-dynasty/Cargo.toml",
            "--all-targets", "--", "-D", "warnings"
        ])
        self.assertEqual(calls[2].args[0], [
            "cargo", "test", "--manifest-path", "services/football-dynasty/Cargo.toml", "--all-targets"
        ])
        self.assertEqual(calls[2].kwargs["extra_env"], {"DATABASE_URL": test_database_url})
        self.assertTrue(all("SUPABASE_DB_URL" not in call.kwargs.get("extra_env", {}) for call in calls))

    def test_rust_validation_fails_closed_without_manifest(self):
        from worker import Worker

        worker = Worker.__new__(Worker)
        with tempfile.TemporaryDirectory() as directory:
            with self.assertRaisesRegex(RuntimeError, "Cargo.toml is missing"):
                worker._validate(
                    Path(directory),
                    ["services/football-dynasty/src/roster.rs"],
                )



    def test_extract_agent_json_parses_fenced_object(self):
        from worker import extract_agent_json

        fence = chr(96) * 3
        value = extract_agent_json(fence + 'json\n{"verdict":"approve","findings":[]}\n' + fence)
        self.assertEqual(value["verdict"], "approve")
        self.assertEqual(value["findings"], [])

    def test_extract_agent_json_rejects_non_object(self):
        from worker import extract_agent_json

        with self.assertRaises(RuntimeError):
            extract_agent_json("No structured handoff")

    def test_fable_architect_agent_uses_anthropic_json_mode(self):
        from worker import ask_starimg_agent

        payload_text = '{"goal":"complete task","steps":["inspect","implement"],"risks":[],"acceptance_checks":["tests"]}'
        with patch("worker.starimg_anthropic_stream_completion", return_value={
            "choices": [{"message": {"content": payload_text}}],
            "usage": {"input_tokens": 12, "output_tokens": 20},
        }) as completion:
            answer, usage = ask_starimg_agent(
                "https://ai.starimg.ru/v1", "test-key", "claude-fable-5-2",
                "architect", "Implement task", 394, "repository context",
            )
        self.assertEqual(answer, payload_text)
        self.assertEqual(usage["output_tokens"], 20)
        payload = completion.call_args.args[2]
        self.assertEqual(payload["model"], "claude-fable-5-2")
        self.assertEqual(payload["stream"], False)
        self.assertEqual(payload["thinking"], {"type": "adaptive", "display": "summarized"})
        self.assertEqual(payload["output_config"], {"effort": "medium"})
        self.assertNotIn("temperature", payload)

    def test_full_file_fallback_strips_outer_fence_and_writes_only_safe_target(self):
        from worker import write_full_file_content

        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            write_full_file_content(
                root,
                "services/football-dynasty/src/roster.rs",
                "```rust\npub struct Roster { pub players: Vec<String> }\n```",
            )
            written = (root / "services/football-dynasty/src/roster.rs").read_text()
            self.assertEqual(written, "pub struct Roster { pub players: Vec<String> }\n")
            with self.assertRaisesRegex(RuntimeError, "restricted path"):
                write_full_file_content(root, "../../secrets.env", "secret=bad")

    def test_full_file_fallback_rejects_diff_instead_of_file_content(self):
        with self.assertRaisesRegex(RuntimeError, "complete file content"):
            extract_full_file_content("diff --git a/a b/a\n@@ -1 +1 @@\n-old\n+new", "a")

    def test_github_actions_check_summary_waits_for_all_jobs_and_ignores_vercel(self):
        success = github_actions_check_summary([
            {"name": "python-tests", "status": "completed", "conclusion": "success",
             "app": {"slug": "github-actions", "name": "GitHub Actions"}},
            {"name": "Vercel", "status": "completed", "conclusion": "failure",
             "app": {"slug": "vercel", "name": "Vercel"}},
        ])
        self.assertEqual(success["state"], "success")
        pending = github_actions_check_summary([
            {"name": "rust-tests", "status": "in_progress", "app": {"slug": "github-actions"}}
        ])
        self.assertEqual(pending["state"], "pending")
        failed = github_actions_check_summary([
            {"name": "rust-tests", "status": "completed", "conclusion": "failure",
             "app": {"slug": "github-actions"}}
        ])
        self.assertEqual(failed["state"], "failure")

    def test_reviewable_pr_requires_autonomous_branch_and_marker(self):
        from worker import is_reviewable_pr

        pr = {
            "draft": True,
            "body": "Automated task <!-- sherlock-agent-task:123 -->",
            "head": {"ref": "ai/task-394-123"},
        }
        self.assertTrue(is_reviewable_pr(pr))
        pr["head"]["ref"] = "feature/manual-change"
        self.assertFalse(is_reviewable_pr(pr))
        pr["head"]["ref"] = "ai/task-394-123"
        pr["body"] = "ordinary PR"
        self.assertFalse(is_reviewable_pr(pr))

    def test_runtime_control_plane_pr_is_reviewable_only_with_marker(self):
        from worker import is_reviewable_pr, reviewer_issue_number

        pr = {
            "number": 406,
            "draft": True,
            "body": "Runtime control plane <!-- sherlock-agent-runtime-review:20261113 -->",
            "head": {"ref": "feat/sherlock-multi-agent-runtime-20261113"},
        }
        self.assertTrue(is_reviewable_pr(pr))
        self.assertEqual(reviewer_issue_number(pr), 406)
        pr["body"] = "Runtime control plane"
        self.assertFalse(is_reviewable_pr(pr))
        pr["body"] = "Runtime control plane <!-- sherlock-agent-runtime-review:20261113 -->"
        pr["draft"] = True
        self.assertTrue(is_reviewable_pr(pr))


    def test_review_marker_is_scoped_to_exact_head_sha(self):
        from worker import has_review_marker

        comments = [{"body": "Reviewed <!-- sherlock-agent-review:abc123 -->"}]
        self.assertTrue(has_review_marker(comments, "abc123"))
        self.assertFalse(has_review_marker(comments, "def456"))

    def test_railway_preflight_falls_back_to_workspace_token(self):
        from worker import integration_preflight

        calls = []

        def fake_provider_request(url, token, method="GET", payload=None,
                                  token_header="Authorization", timeout=20):
            if "railway.com" in url:
                query = (payload or {}).get("query", "")
                calls.append((query, token_header))
                if "me {" in query:
                    return {"errors": [{"message": "not authorized"}]}
                if "workspace(" in query:
                    return {"data": {"workspace": {"id": "workspace-id", "name": "workspace"}}}
                raise AssertionError("Unexpected Railway query")
            raise AssertionError(f"Unexpected provider URL: {url}")

        with patch.dict(os.environ, {
            "RAILWAY": "railway-secret",
            "RAILWAY_WORKSPACE_ID": "workspace-id",
        }, clear=True), patch("worker.provider_request_json", side_effect=fake_provider_request):
            result = integration_preflight()

        self.assertEqual(result["railway_api"], {"status": "connected", "scope": "workspace"})
        self.assertEqual(len(calls), 2)
        self.assertEqual(calls[0][1], "Authorization")
        self.assertEqual(calls[1][1], "Authorization")

    def test_cloudflare_preflight_rejects_inactive_tokens(self):
        from worker import cloudflare_token_probe

        with patch("worker.provider_request_json", return_value={
            "success": True, "result": {"status": "disabled"}
        }):
            with self.assertRaisesRegex(RuntimeError, "disabled"):
                cloudflare_token_probe("test-token")


    def test_integration_preflight_reports_unconfigured_services_without_secrets(self):
        from worker import integration_preflight

        with patch.dict(os.environ, {}, clear=True):
            result = integration_preflight()
        for provider in ("cloudflare", "fly", "neon", "railway_api", "render", "supabase", "vercel"):
            self.assertEqual(result[provider]["status"], "not_configured", provider)

    def test_integration_preflight_checks_configured_providers_without_returning_tokens(self):
        from worker import integration_preflight

        secrets = {
            "CLOUDFLARE_API_TOKEN": "cloudflare-secret",
            "FLY_API_TOKEN": "fly-secret",
            "NEON_API_KEY": "neon-secret",
            "RAILWAY": "railway-secret",
            "RENDER_API_KEY": "render-secret",
            "SUPABASE_ACCESS_TOKEN": "supabase-secret",
            "SUPABASE_PROJECT_REF": "test-project",
            "VERCEL_TOKEN": "vercel-secret",
            "VERCEL_PROJECT_ID": "project-id",
            "VERCEL_TEAM_ID": "team-id",
        }

        def fake_provider_request(url, token, method="GET", payload=None,
                                  token_header="Authorization", timeout=20):
            if "cloudflare" in url:
                return {"success": True, "result": {"status": "active"}}
            if "machines.dev" in url:
                return {"total_apps": 2}
            if "neon.tech" in url:
                return {"projects": [{}, {}]}
            if "render.com" in url:
                return [{}, {}]
            if "railway.com" in url:
                return {"data": {"me": {"name": "workspace"}}}
            if "supabase.com" in url:
                return {"status": "ACTIVE", "region": "eu-central-1", "database_version": "16"}
            if "/v9/projects/" in url:
                return {"name": "sherlock"}
            if "/v6/deployments" in url:
                return {"deployments": [{"readyState": "READY", "meta": {"githubCommitSha": "abc"}}]}
            raise AssertionError(f"Unexpected provider URL: {url}")

        with patch.dict(os.environ, secrets, clear=True), \
             patch("worker.provider_request_json", side_effect=fake_provider_request):
            result = integration_preflight()

        for provider in ("cloudflare", "fly", "neon", "railway_api", "render", "supabase", "vercel"):
            self.assertEqual(result[provider]["status"], "connected", provider)
        rendered = json.dumps(result)
        for secret in secrets.values():
            self.assertNotIn(secret, rendered)



    def test_blocking_findings_accepts_only_declared_severities(self):
        from worker import blocking_findings

        findings = [
            {"severity": "minor", "problem": "style"},
            {"severity": "major", "problem": "missing guard"},
            {"severity": "blocker", "problem": "unsafe write"},
        ]
        self.assertEqual(len(blocking_findings(findings)), 2)

    def test_blocking_findings_rejects_unknown_severity_fail_closed(self):
        from worker import blocking_findings

        with self.assertRaisesRegex(RuntimeError, "unsupported severity"):
            blocking_findings([{"severity": "critical", "problem": "unknown level"}])



    def test_architect_handoff_requires_all_contract_fields(self):
        from worker import validate_architect_plan

        valid = {
            "goal": "complete task",
            "steps": ["inspect", "implement"],
            "risks": [],
            "acceptance_checks": ["tests"],
        }
        self.assertEqual(validate_architect_plan(valid), valid)
        with self.assertRaisesRegex(RuntimeError, "acceptance_checks"):
            validate_architect_plan({"goal": "x", "steps": [], "risks": []})

    def test_recovered_task_branch_creates_pr_without_unbound_handoffs(self):
        from worker import Worker

        worker = object.__new__(Worker)
        worker.attempted = set()
        worker.owner = "Aloews"
        worker.repo = "Aloews/sherlock-scholes-"
        worker.token = "test-token"
        worker.default_branch = "main"
        comment = {
            "id": 12345,
            "body": "/ai finish task",
            "user": {"login": "Aloews"},
            "issue_url": "https://api.github.com/repos/Aloews/sherlock-scholes-/issues/77",
            "html_url": "https://github.com/Aloews/sherlock-scholes-/issues/77#issuecomment-12345",
        }
        with patch("worker.request_json", return_value={"title": "test", "body": "task"}), \
             patch.object(Worker, "_existing_pr", return_value=None), \
             patch.object(Worker, "_branch_exists", return_value=True), \
             patch.object(Worker, "_create_pr", return_value={
                 "number": 88, "html_url": "https://github.com/Aloews/sherlock-scholes-/pull/88",
                 "head": {"sha": "abc123"},
             }) as create_pr, \
             patch.object(Worker, "_wait_for_github_actions", return_value={"state": "success", "checks": []}), \
             patch.object(Worker, "_post_task_result"):
            worker.process(comment)

        self.assertEqual(worker.attempted, {12345})
        self.assertEqual(create_pr.call_args.args[:4], (
            77, 12345, "ai/task-77-12345",
            "https://github.com/Aloews/sherlock-scholes-/issues/77#issuecomment-12345",
        ))
        self.assertIn("Recovered an existing isolated task branch", create_pr.call_args.args[4])
        self.assertEqual(create_pr.call_args.args[5]["verdict"], "not_run")


    def test_reviewer_handoff_requires_summary_and_findings(self):
        from worker import validate_reviewer_output

        self.assertEqual(
            validate_reviewer_output({"summary": "Reviewed", "findings": []}),
            [],
        )
        with self.assertRaisesRegex(RuntimeError, "summary"):
            validate_reviewer_output({"findings": []})
        with self.assertRaisesRegex(RuntimeError, "JSON array"):
            validate_reviewer_output({"summary": "Reviewed"})


class UsageAccountingTests(unittest.TestCase):
    def test_summarize_usage_aggregates_anthropic_and_openai_counters(self):
        from worker import summarize_usage

        summary = summarize_usage([
            {
                "input_tokens": 1200,
                "output_tokens": 350,
                "cache_read_input_tokens": 400,
                "cache_creation_input_tokens": 80,
            },
            {"prompt_tokens": 700, "completion_tokens": 200, "total_tokens": 900},
        ])
        self.assertEqual(summary["calls"], 2)
        self.assertEqual(summary["input_tokens"], 1900)
        self.assertEqual(summary["output_tokens"], 550)
        self.assertEqual(summary["cache_read_input_tokens"], 400)
        self.assertEqual(summary["cache_creation_input_tokens"], 80)
        self.assertEqual(summary["total_tokens"], 2930)

    def test_summarize_usage_handles_missing_usage_without_inventing_tokens(self):
        from worker import summarize_usage

        self.assertEqual(summarize_usage([{}, {}]), {"calls": 2})


if __name__ == "__main__":
    unittest.main()
