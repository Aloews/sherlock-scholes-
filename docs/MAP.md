# Sherlock Scholes — Project Execution Map

> **Purpose:** keep the team focused on shipping a better football product and collecting trustworthy football data. This is an execution map, not a chronological work diary.
>
> **Last structure review:** 2026-11-11  
> **Canonical product:** Telegram Mini App — https://sherlock-scholes.vercel.app  
> **Repository:** https://github.com/Aloews/sherlock-scholes-  
> **Legacy map:** [Archived 2026-11-11](archive/MAP-2026-11-11-pre-outcome-rewrite.md)


## Production reliability closure — 2026-12-04

**Current main:** `a6b4b2861da3603f07d73de716c9d438b5651fc0`. Production Vercel deployment `dpl_AfeKXrXFwn414hZB2DJbNm7qWAKc` is `READY` on this exact SHA; aliases include `sherlock-scholes.vercel.app`. PR #488 and #489 both passed their exact-head CI before merge, including Rust, SQL regression, real Chromium → Rust API → disposable PostgreSQL → fresh-context journey, frontend, build, Python, Edge Functions, mutation, and Qwen policy checks. Voice check remains skipped because no live endpoint is configured.

### Database security and queue permissions

- PR [#485](https://github.com/Aloews/sherlock-scholes-/pull/485) is merged. Production migration `profile_backfill_claim_cursor_rls_20261204` enables RLS on the internal claim cursor. Table ACL grants no direct access to `anon`, `authenticated`, or `service_role`; the `SECURITY DEFINER` claim RPC is executable only by `service_role`. Tested the actual claim RPC under `SET LOCAL ROLE service_role` with RLS enabled inside a `ROLLBACK` transaction.
- The RLS change above is verified, but the Supabase security advisor does **not** return zero findings. Latest review still reports 53 `function_search_path_mutable` warnings, 173 `anon_security_definer_function_executable` warnings, 173 `authenticated_security_definer_function_executable` warnings, one `extension_in_public` warning, and 70 informational `rls_enabled_no_policy` findings. These need function-by-function owner/ACL/search_path review; do not blanket-grant/revoke or auto-enable RLS without checking each caller.
- Photo backfill remains an upstream-limited backlog. Latest live snapshot: `photo_tm` 2,467 succeeded, 7,696 pending, 659 failed, 29 `no_data`; `photo_qid` 2,900 succeeded, 2,781 `no_data`, 4 failed; `photo_sw` 3,333 succeeded, 464 `no_data`. Recent scheduled runs did write verified photos, but Transfermarkt frequently returns HTTP 202 without a usable image and SoccerWiki has no confirmed match for many remaining identities. No placeholder photos or forged completions were written.

### Club cache rebuild recovery

- PR [#486](https://github.com/Aloews/sherlock-scholes-/pull/486) is merged. Migration `club_rebuild_skip_unchanged_rows_20261204` adds conditional no-op guards to the match/squad cache UPSERTs and resolves each unique Sports.ru club slug once. It preserves current source selection and Wikidata precedence; unchanged facts no longer rewrite rows.
- PR [#487](https://github.com/Aloews/sherlock-scholes-/pull/487) is merged. Migration `club_alias_normalize_after_aggregate_20261204` aggregates raw `(scope, ru, en)` pairs before transliteration. The same-match query fell from 52.85s to 1.84s on the same production data with 786 equivalent normalized results. Full `build_club_aliases()` fell from 70.48s to 11.35s and still produced 2,534 aliases.
- The full `rebuild_clubs_all()` was re-verified after alias aggregation: rollback-only execution completed in 78.3s with a 115s statement timeout; the normal production invocation then committed successfully in 80.1s. Post-run tables: 5,191 `football_club`, 24,363 active `club_squad`, 32,935 total `club_squad`, 61,055 `club_match`, 5,585 `club_name_seen`, and 2,534 `club_alias`. The user-facing Football Dynasty campaign tables were not touched. The last pg_cron history still has the old Dec 4 06:25 UTC timeout, so the next scheduled daily invocation remains pending verification; the direct production call is verified, but scheduled recovery is not yet verified.
- Cron job 15 `rebuild-football-clubs` remains active on its existing `25 6 * * *` UTC schedule. Its latest pg_cron history row still records the pre-fix failure. The direct full production refresh succeeded, but the next scheduled invocation has not yet been observed; do not mark scheduled-run recovery fully verified until that history row succeeds.

### Football Dynasty production acceptance boundary

- Production FD data is unchanged by the club-cache refresh: 2 campaigns, 24 season fixtures, 0 played fixtures, 0 match events, 0 spatial events, 0 heatmaps, 19 training plans, 0 training-log rows.
- The browser/API/PostgreSQL/fresh-context CI journey passes on the exact main SHA, but it uses disposable CI PostgreSQL and a test Telegram verifier. A real authenticated Telegram Mini App campaign read/save/reload on the production database is still **NOT VERIFIED** because no live user `initData` session was available in this execution environment.
- Do not create a synthetic production match, advance a campaign date, or insert demonstration match/heatmap rows. A real spatial report can only exist after a genuine match has been played through an authenticated campaign.
- FD-UI-01/02 remain the priority. FD-UI-03 stays deferred until the real authenticated production reload and played-match report journey are accepted.

---

## Reliability recovery observation — 2026-12-04 08:38 UTC

**Repository state:** `main` was observed at `1170db06d01e0541a41a69b8e0511e2687743360` (commit timestamp 2026-12-03 22:45:39Z). PR [#463](https://github.com/Aloews/sherlock-scholes-/pull/463), branch `fix/backfill-queue-timeout-20261201`, is already merged. Its head was `b91366dfb086fc22aa5265579bd113b4da9cff27`; merge commit was `861818352469ef36007061ef184ade0b77f76ab1`. The PR base recorded at merge was `8f472ef761884d5c30872d78cee7ab2530ac771f`, so the PR base was current at merge time. Inline review threads: 0; submitted reviews: 0.

**Exact PR-head checks:** 22 check runs on `b91366dfb086fc22aa5265579bd113b4da9cff27`: 19 success, 3 skipped (`voice-check`, `player-photos`, `season-stats`). Skipped checks are NOT VERIFIED, not PASS. [Exact-head check summary](https://github.com/Aloews/sherlock-scholes-/commit/b91366dfb086fc22aa5265579bd113b4da9cff27/checks).

**Merge-commit check inventory:** GitHub currently exposes 39 check runs associated with `861818352469ef36007061ef184ade0b77f76ab1`: 29 success and 10 skipped, 0 failed. This inventory spans several workflow runs and is not one single CI execution. Skipped entries include voice, refresh, player-photos, season-stats, and optional AI/policy jobs; each remains NOT VERIFIED. The focused queue-test workflow run [46699055648](https://github.com/Aloews/sherlock-scholes-/actions/runs/46699055648) reported queue-tests and mutation success, alongside build, frontend, Python, SQL, Rust, and edge-function checks. The PR merge itself is historical; no new check was started in this observation.

**Production Supabase read-only observation:** project `konoavrduynecxblqfvq`, database `postgres`, observed at `2026-12-04 08:38:22.815222+00` via read-only SQL. `profile_backfill_jobs`: 7,982 pending, 0 running, 663 failed, 3,288 no_data, 14,274 succeeded. All 7,982 pending rows are `photo_tm`, with `attempts=0` and retry limit `max_attempts=3`; zero pending rows have `max_attempts=0`, and zero pending rows are exhausted. Oldest pending row was created `2026-10-21 11:06:44.227858+00`; its last update was `2026-10-22 06:51:53.921138+00`. This is a stale backlog, but it is currently claimable. The worker's production schema is present: `claim_profile_backfill_jobs`, `enqueue_profile_backfill_jobs`, `finish_profile_backfill_job`, plus the claim cursor and queue indexes. No production row was changed during this observation.

**Bounded worker execution remains NOT VERIFIED:** the existing `.github/workflows/profile-backfill-queue.yml` supports manual inputs `enqueue_only`, `max_jobs`, and `enqueue_limit`; its worker command uses `--batch-size 1`. The automatic schedule/workflow-run path overrides limits to 120 jobs and enqueue limit 100, so it is not equivalent to the requested 10-job batch. This execution environment's connected GitHub actions expose read/check/log and rerun-job operations but no workflow-dispatch operation. Therefore no manual production run was triggered and no write was attempted. Before execution, dispatch explicitly with `enqueue_only=false`, `max_jobs=10`, `enqueue_limit=1`; then verify claimed IDs, source provenance, status, retry errors, read-after-write rows, pending count and oldest pending age. Do not treat a successful unrelated backfill/coverage job as proof of this queue worker.

**Next cron reliability blocker — seven consecutive failures independently confirmed:** production `cron.job` job 15, name `rebuild-football-clubs`, is active on schedule `25 6 * * *` and executes `select public.rebuild_clubs_all()`. The seven latest `cron.job_run_details` rows (2026-11-28 through 2026-12-04) are all `failed`, each lasting about 120 seconds. Failure contexts identify different expensive stages: repeated `rebuild_club_matches()` INSERT/UPSERT, `rebuild_club_squads()` INSERT/UPSERT and squad evidence resolution. The 2026-12-04 run (runid 202732, 06:25:00–06:27:00 UTC) timed out in the match rebuild INSERT. The 2026-12-03 run (runid 199947) timed out in the squad INSERT. This is not a single 30-second timeout-only defect; the wrapper executes several sequential rebuild stages and a stage can consume the available budget before later stages run.

**Live schema and plan facts (same read-only observation):** `player_match_stats` contains 336,294 rows; `player_match_days` 286,614; `club_name_seen` 5,527; `club_match` 60,476; `club_squad` 32,831. `rebuild_clubs_all()` calls, in order, `rebuild_football_clubs`, `merge_seeded_clubs`, `rebuild_club_squads`, `rebuild_club_matches`, `prune_orphan_clubs`, crest application and name resolution. The live `rebuild_club_matches()` function has `statement_timeout='30s'`; it deduplicates a 365-day window from `player_match_stats`, joins both sides against `club_name_seen`, then performs an upsert. Relevant indexes include `player_match_stats_club_refresh_idx`, `player_match_stats_pkey`, `club_name_seen_pkey`, `club_match_pkey`, and squad current/card indexes. Read-only EXPLAIN estimates for the match-day derivation scan about 336k source rows and deduplicate to about 33.6k rows (estimated total cost ~30,040); the 400-day squad/match evidence join estimates ~33.5k input rows and 194 grouped rows (cost ~32,586). These are planner estimates, not measured execution times. No production migration or timeout change was made.

**Required next implementation:** build resumable, keyset-bounded match and squad rebuild stages with stable checkpoints and idempotent upserts; avoid full-table destructive replacement and preserve current club/squad rows until a stage is fully verified. Add regression tests for restart/resume, duplicate resolution, source precedence, and partial-stage failure. Verify each stage in an isolated disposable PostgreSQL database with representative production-sized fixtures and EXPLAIN/ANALYZE there. Only then prepare a reviewed migration under release rules, deploy once, and verify production freshness timestamps/counts advance. Do not simply increase the 30-second timeout.

**Sources:** [PR #463](https://github.com/Aloews/sherlock-scholes-/pull/463), [focused queue workflow](https://github.com/Aloews/sherlock-scholes-/actions/runs/46699055648), [merge commit checks](https://github.com/Aloews/sherlock-scholes-/commit/861818352469ef36007061ef184ade0b77f76ab1/checks), [main SHA](https://github.com/Aloews/sherlock-scholes-/commit/1170db06d01e0541a41a69b8e0511e2687743360), [profile-backfill workflow](https://github.com/Aloews/sherlock-scholes-/blob/main/.github/workflows/profile-backfill-queue.yml).

---

## Current execution audit — 2026-12-03

**Follow-up after the initial audit (Dec 3, 19:55 UTC):** main is at `82f980eade2fb310b4fc440d4a6702c4c8da2ca5`. The invalid `.github/workflows/local-ai-content.yml` has been deleted; its job-level `OLLAMA_MODELS: ${{ runner.temp }}` expression referenced a runner-only context before a runner existed, causing GitHub to mark the whole workflow failed with zero jobs. It has been replaced by `.github/workflows/local-ai-queue-worker.yml`, with a static `/tmp/ollama-models` cache path, offline contract tests on every main push, and a separate scheduled/manual Ollama/Qwen processing job. New workflow push runs [47157053832](https://github.com/Aloews/sherlock-scholes-/actions/runs/47157053832), [47157206167](https://github.com/Aloews/sherlock-scholes-/actions/runs/47157206167), and [47158079252](https://github.com/Aloews/sherlock-scholes-/actions/runs/47158079252) passed; on push the `contract` job succeeds and `process` is correctly skipped. **Not yet verified:** no scheduled run of the replacement workflow or production queue claim/write has been observed. Production still has 5 queued `smart_deck_build` jobs and 2 queued `smart_deck_editorial` jobs; the completed build count remains 1 with no new updates since 15:04 UTC. Do not claim real Qwen inference or Smart Deck restoration until a scheduled or explicit manual run proves the Ollama pull, worker process, durable job completion and an authenticated Telegram request.

- **Sherlock Civilization Rust/WASM Preview — build verified:** Vercel project `sherlock-tv` has been reconfigured from the stale Vite command to `bash scripts/vercel-build-web.sh`, output `crates/web/dist`, and a Cargo-aware ignore step. Preview deployment [dpl_EpxzS3BN9DBwxnzqUFcAQRbuvnwW](https://vercel.com/aloews-projects/sherlock-tv/EpxzS3BN9DBwxnzqUFcAQRbuvnwW) is `READY` at [sherlock-dsl8ujlt5-aloews-projects.vercel.app](https://sherlock-dsl8ujlt5-aloews-projects.vercel.app) for exact PR #20 SHA `a6a2be7d6bb5fd2ef5fc09bfc319616a27779e1b`. Build logs prove `sherlock-web` release compilation, wasm-bindgen/wasm-opt installation, non-empty WASM bundle verification and `Deployment completed`. This validates the Leptos/WASM frontend build only; no API hosting, authenticated runtime path, production alias switch, or production deployment is claimed.
**Audit boundary:** cross-project verification of GitHub Actions, GitHub branches/PRs, Vercel deployments, Railway service state, and production Supabase. One additive, non-destructive RPC migration was applied to production as detailed below. No odds credits were spent by a retry; no draft PR was merged or deployed.

### Production repair completed

- **Young-talent market-watch RPC:** production migration `20261203134547_young_talent_market_watch_query` is registered in Supabase migration history. The deployed function is `SECURITY INVOKER`; `service_role` has execute permission while `anon` and `authenticated` do not. The repository SQL regression passed in a transaction: it checked prior-value comparison, a 50% value change, momentum score, award wins, confidence, and equivalence with the legacy view. The live RPC returned 100 rows for 2026-12-03, including 1 high-confidence row, with scores from 38.652 to 92.500.
- **Remaining verification:** workflow run [47067185031](https://github.com/Aloews/sherlock-scholes-/actions/runs/47067185031) had already written 255 player-value changes before its subsequent RPC call returned 404. The missing function is now deployed, but the original Actions run remains failed. Do not replay the full scraper manually; the next scheduled run must verify the end-to-end job.
- **Odds collector false failure — merged and deployed (Dec 3):** workflow run [47073412033](https://github.com/Aloews/sherlock-scholes-/actions/runs/47073412033) stopped at an existing idempotency key even though all 10 configured leagues had completed (162 provider events; 10 credits total). PR [#470](https://github.com/Aloews/sherlock-scholes-/pull/470) is merged; follow-up zero-event handling is on main commit `2c2b255364db18b39237e9c62e47f726911f2842`. The function now classifies a prior `success` ledger row with a non-null response count (including zero) as a successful no-op, separates active reservations, fails closed for failed/missing reservations, checks ledger finalization, and verifies all ten successful daily league rows rather than requiring duplicate invocations to write new rows. Exact-head checks: 18 passed, 3 skipped (`voice-check`, `player-photos`, `season-stats`), 0 failed. Production Supabase Edge Function `football-odds` is active at version 7; JWT verification remains enabled. Production ledger re-read showed 10 successful leagues, 162 provider events, 10 credits, 0 failed and 0 reserved. **Remaining gate:** a live post-deploy duplicate invocation was not verified from this environment; the next scheduled workflow must prove the successful no-op response. Do not clear today's ledger or retry with a new request key.
- **Transfermarkt freshness:** the Dec 3 `daily-enrich` freshness watcher still fails. Club requests were 4.6 days old against a 3-day threshold; transfer history was 15.7 days old against a 4-day threshold. Other successful collector steps do not close this freshness gap.
- **Scheduled player enrichment:** workflow [47111681210](https://github.com/Aloews/sherlock-scholes-/actions/runs/47111681210) had its tests and season-stats jobs green while the Soccer Wiki player-photo job was still in progress at the time of this audit. This is data enrichment, not feature development.

### Autonomous execution and project integration

- **Railway engineering agents:** `stream-service` and `sherlock-ai-bot` are configured as five-minute cron services. At audit time, one reported `cronRunning`, the other `cronSucceeded`, with zero reported failures in the prior 24 hours. Both deploy from `feat/sherlock-multi-agent-runtime-20261113` at commit `fb5b38c24e85da1dbac07c6aa8a3ebc2d159399c` (Nov 19); PR [#406](https://github.com/Aloews/sherlock-scholes-/pull/406) remains draft and the branch head has not advanced. Railway log queries are unavailable because RailQL is not enabled for this account. Classify the scheduler as running, but do not claim autonomous code delivery without new commits, diffs, and exact-head checks.
- **Universal Service Hub R0:** PR [#118](https://github.com/Aloews/russian-dev-projects/pull/118) has passing exact-head CI on `67f662bd14a329afe998b00bbc6406e7f671576b`, including Rust checks, local Compose/API/PostgreSQL smoke, task idempotency, leases, crash recovery, artifact checksums, and project-boundary API tests. It remains unmerged and undeployed. The PR itself records a production blocker: the global dispatcher can read task payloads across projects; PostgreSQL RLS and tenant-specific worker row policies are not implemented. Real Qwen inference and browser E2E are also unverified. Do not merge or deploy this candidate as production-ready.
- **Football Dynasty API:** Railway production service is sleeping and points to commit `d6fb79e2411adf50f3ab742710a2304f50f1af0d` on `feat/fd-cloud-backend-rebased`; the branch head is `ea72f59de299b91b8f9d16b786979a8799e24798` (Dec 1) and PR [#22](https://github.com/Aloews/Sherlock/pull/22) remains draft. The production service is therefore not verified at the latest candidate SHA. Authenticated browser → Axum → PostgreSQL → reload acceptance remains open.
- **Sherlock Civilization / sherlock-tv:** latest Vercel production deployment at main SHA `b3582911a62d594efe2f65eff51c649173b6efe1` failed because the project still executes `vite build` and `vite` is not installed. The repository is a Rust workspace with a Leptos WASM client and documents Trunk as its build path; root `package.json` and `vercel.json` are absent. The stable alias still points to an older successful deployment. Do not add a dummy Vite package; replace the stale Vercel pipeline with a real Trunk/WASM build and define separate API hosting before calling the Rust world sim deployed.
- **Slotbound:** the dedicated Vercel project named `slotbound` has no production deployments. The `novel-forge` Vercel project has a recent successful deployment from repository `Aloews/Novel-forge`, but that does not prove that the separate Rust rewrite in `Aloews/full` is deployed. In `Aloews/full`, main explicitly reverted to keep Slotbound work isolated; PR #15 is still open against a feature branch, not main.
- **Deployment interpretation:** the latest Sherlock Scholes Vercel attempt was cancelled because the configured Ignored Build Step returned 0; this is an intentional skip, not a failed build. Do not count it as either a fresh deployment or a build failure.

### Next execution order

1. Keep the scope on existing release blockers; do not open new feature tracks.
2. Verify the next scheduled youth-market run after the production RPC migration.
3. Correct odds idempotency reporting so an already-successful 10-league ledger is a successful no-op, while genuine budget exhaustion, a stale reservation, and provider/database errors still fail.
4. Restore Transfermarkt club and transfer-history freshness with bounded, source-aware jobs.
5. For Smart Deck AI, prove one scheduled `qwen2.5:3b` inference and one authenticated Telegram request through enqueue → worker → persisted result → canonical cards. The current workflow failures and absent evidence do not permit claiming restoration.
6. Replace or retire the stale Railway agent cron branch only after proving the intended task-consumption path; require a new commit, exact SHA, CI, and runtime evidence for any claimed code change.
7. Close UHS tenant isolation and real-model/browser gates before merge or deployment.
8. Rebase Football Dynasty and verify the full production persistence/reload path before promoting its sleeping Railway service.
9. Repair Sherlock Civilization's Vercel build around Rust/Trunk and a separately hosted API; do not mask the build mismatch with Vite dependencies.
10. Confirm the exact code source and deployment target for the Slotbound Rust rewrite before calling it live.

**Evidence rule:** scheduled invocations, successful container builds, a green CI run, a draft PR, or an active cron state are not shipped outcomes. Delivery requires a current commit, passing exact-head checks, a working runtime, and the complete user path with durable state and reload verification.

## Historical execution audit — 2026-12-02

**Active objective:** restore the Telegram Mini App AI chat using the deployed local-Qwen queue, verify one authenticated request end-to-end, then resume draining the profile-enrichment backlog. The enqueue-timeout and worker-diagnostic security fixes are merged.


### AI chat outage and local-model recovery (P0)

- **Production symptom:** the old `smart-deck-builder` Edge Function returned HTTP 502 because its direct Starimg request received HTTP 402 `api_key_token_limit_exceeded` (`insufficient_balance_error`). Supabase function logs on Dec 2 19:31–19:32 UTC confirmed the cause; this was not a frontend input bug.
- **Root cause:** Production had `smart-deck-builder` v15 with direct Anthropic/Starimg calls, while `main` already contained the local queue implementation. The three prerequisite SQL migrations were absent and no local Ollama worker was active.
- **Production repair completed:** migrations `20261130180000_local_ai_content_jobs`, `20261130183000_digest_schedule_independent_of_model`, and `20261201120000_local_ai_clip_title_candidates` were applied. `local_ai_jobs` now exists with RLS enabled; queue RPC privileges were read back as service-role-only.
- **Edge Function rollout completed:** Production versions are now `smart-deck-builder` v17, `smart-deck-editorial` v4, `digest-summary` v26, and `football-digest` v36. The builder no longer calls Starimg directly; it verifies Telegram identity, enqueues a canonical card-ID selection job, and polls its owner-scoped result.
- **Remaining runtime gate:** the GitHub-hosted Ollama worker must execute a scheduled run, load `qwen2.5:3b`, claim a job, persist the result, and complete it. The five-minute workflow was previously inert because its external `LOCAL_AI_WORKER_ENABLED` variable was not enabled. PR #468 removes that blocker for scheduled main-branch runs while keeping PR/push events offline-only and manual dispatch opt-in.
- **Do not call the chat fully restored yet:** no successful production Ollama inference or authenticated Telegram → queued job → returned canonical cards has been observed. Verify the first scheduled run and a real user query before closing this blocker.
### Verified blockers

- **Queue refill timeout (P0, code fix merged):** main workflow run [46690991988](https://github.com/Aloews/sherlock-scholes-/actions/runs/46690991988) failed before claiming work because `enqueue_profile_backfill_jobs` returned PostgreSQL `57014 statement timeout`. PR [#463](https://github.com/Aloews/sherlock-scholes-/pull/463) is merged. The worker now skips refill while runnable work exists, repairs bounded legacy retry-state inconsistencies with compare-and-set predicates, and scans pending work by stable keyset pagination. The database-side refill RPC remains bounded to 1,000.
- **Worker diagnostic credential leak (P0, code fix merged):** PR [#466](https://github.com/Aloews/sherlock-scholes-/pull/466) fixed double-escaped redaction patterns that could leave upstream Bearer/API/access/refresh tokens in HTTP error diagnostics. The fix is centralized in `docs/profile_backfill_queue.py` and has a regression test with independent synthetic credentials. Exact PR-head CI run [46949565128](https://github.com/Aloews/sherlock-scholes-/actions/runs/46949565128) passed: Python tests (including **41 profile-backfill queue tests**), frontend tests, build, SQL/queue checks, and mutation testing (**87.57%**, above the 80% threshold). `voice-check`, `player-photos`, and `season-stats` were skipped; they are not reported as passed.
- **Live queue snapshot (read-only, 2026-12-02 19:19:58 UTC):** **26,207 total** jobs — **9,180 pending**, **0 running**, **13,679 succeeded**, **2,784 no_data**, **564 failed**. There are **0** pending rows with `attempts=0 AND max_attempts=0`, and **0** exhausted pending rows. The last 24-hour update counts were 571 succeeded, 323 no_data, 84 pending, and 60 failed. This is evidence of activity, not evidence that the backlog has drained.
- **Pending backlog concentration:** 8,459 `photo_tm`, 685 `photo_qid`, and 36 `season_stats` tasks remain pending. The oldest pending rows date to Oct 21–22; the newest pending update in the snapshot was Dec 2 17:33 UTC. No `photo_sw` tasks were pending in the breakdown.
- **Transfermarkt source failures (P0):** of 564 failed jobs, 560 are `photo_tm` and 4 are `photo_qid`. The latest error groups include 554 Transfermarkt tasks receiving zero-byte HTTP 202 `transient_empty_response` from CloudFront and 6 receiving `blocked_http` 403. Soccer Wiki fallback often returns no identity-verified match. Keep these tasks retryable; never convert a provider outage or an identity mismatch into a verified portrait or a false success.
- **Most recent visible queue workflow run:** [46762607674](https://github.com/Aloews/sherlock-scholes-/actions/runs/46762607674), scheduled Dec 1 22:42 UTC, failed after a bounded batch of 120 jobs: 55 succeeded, 35 no_data, and 30 pending/retry-or-failed. Its logs show repeated Transfermarkt 202 zero-byte responses. The queue should continue to preserve retryable work, but the repeated source failures need to be isolated rather than counted as successful enrichment.
- **Production-write provenance gap:** the latest read-only database snapshot contains updates through Dec 2 17:33 UTC, but the accessible GitHub Actions run list showed no `profile-backfill-queue` run on Dec 2. Identify the job, cron, or operator responsible for these writes from Supabase logs before attributing the progress to the scheduled GitHub workflow. No production queue rows were changed during this audit.
- **Club rebuild timeout (P1, previously verified):** the `rebuild-football-clubs` cron failed 7/7 in the earlier seven-day audit. Read-only logs identified `rebuild_club_matches()` as the timeout point. Its 30-second function-local ceiling already exists from merged PR #369; increasing the timeout alone repeats a failed remedy. The prior read-only `EXPLAIN` estimated 288,047 rows in the rolling 365-day scan and showed index-only scan, incremental sort/unique, and joins against 5,527 club-name aliases. Revalidate the recent run history, then reduce repeated scan/dedup work with bounded incremental stages and normalized team identity; benchmark safely and prove production freshness advancement.
- **Forecast quality remains weak:** the last recorded evaluation showed 2,325 picks per model and 2,096 graded per model; accuracy was 49.33% for LLM and 48.23% for own forecasts. Latest recorded Brier calibration (Nov 30) was 0.2496 vs 0.2505 constant for LLM and 0.2536 vs 0.2508 for own. Treat forecasts as an evaluation problem, not a feature-expansion priority.
- **Young talent ranking:** PR #462 merged on Dec 1. Its date-first RPC benchmark was reported as 18.1s legacy vs 1.37s. Production migration `20261203134547_young_talent_market_watch_query` was applied on Dec 3; its SQL regression passed, permissions were verified service-role-only, and a live query returned 100 ranked rows. The next scheduled `player-market-value-refresh` run must pass end-to-end before closing the workflow incident.
- **Football Dynasty:** PR [#465](https://github.com/Aloews/sherlock-scholes-/pull/465) is merged. Its Vercel Production deployment for SHA `e9718905b00074eb17fe7504599d10bfef71163b` reached READY. This proves the production frontend build/deployment, not the authenticated Telegram → Rust API → PostgreSQL → reload lifecycle. PR #456 and the canonical FD-UI-01/02 acceptance remain separate gates; do not broaden FD work or spend a deployment slot without exact-SHA and production persistence evidence.
- **Local-AI zero-job push failure (fix prepared in PR #469):** prior pushes produced failed zero-job runs for `.github/workflows/local-ai-content.yml`, including [46956814106](https://github.com/Aloews/sherlock-scholes-/actions/runs/46956814106). The follow-up adds a path-limited `push` trigger that runs only offline contract tests; the Ollama production job remains restricted to schedule/manual events.
- **Branch/PR overload:** keep one release objective active, batch deployments, preserve superseded branches, and require evidence before merge. PR count, commits, agent activity, and workflow invocation are not shipped outcomes.

### Acceptance order

1. Merge the local-AI scheduled worker activation change. Verify the exact Actions run loads local `qwen2.5:3b`, claims a job, writes its result, and marks it completed.
2. Exercise one real Telegram-authenticated Smart Deck request and verify the full path: initData validation → canonical catalog → queue insert → local Qwen selection → owner-scoped poll → active canonical cards returned.
3. Verify retry, terminal failure, stale-lease recovery, duplicate enqueue, and owner isolation for `local_ai_jobs`.
4. Reconcile the Dec 2 profile-backfill database updates with their actual producer using read-only Supabase logs/cron evidence. Do not start a competing worker.
5. Drain the existing 9,180 pending profile jobs with bounded batches. Keep upstream 202/403 and no-identity outcomes retryable; measure source-specific success and retry rates.
6. Once the profile queue is stable, revalidate the 7/7 club-rebuild failure and implement incremental bounded rebuild stages rather than increasing statement timeouts.
7. Confirm the young-talent ranking RPC is live and fresh in production; resume canonical FD-UI-01/02 only after authenticated Telegram → Axum → PostgreSQL → reload acceptance passes. Keep forecasts and unrelated rewrites parked.

**Evidence boundary:** CI, disposable PostgreSQL, Preview, production runtime, authenticated Telegram, and production persistence are separate gates. Never report a later gate passed because an earlier one passed.
## 1. Mission and product outcomes

Sherlock Scholes is a football product built around play, discovery, real football data, and useful analysis. Every engineering task must move at least one measurable product outcome:

1. **Play:** users can start and finish a game reliably, invite others, and return.
2. **Discover:** users can explore players, clubs, competitions, matches, and football stories.
3. **Understand:** player and team information is accurate, sourced, current, and comparable.
4. **Predict:** forecasts for matches, individual awards, and team competitions are calibrated against outcomes.
5. **Contribute:** users can create amateur football spaces without being able to alter other users' data.

A feature is not complete because its screen exists. It is complete when its user path works in production, its data is trustworthy, its failure states are handled, and its usage or quality can be measured.

## 2. Current product architecture

```mermaid
flowchart TD
  TG[Telegram Mini App] --> FE[React + Vite + TypeScript]
  FE --> SB[Supabase Postgres / PostgREST / RPC]
  FE --> EF[Supabase Edge Functions]
  EF --> SB
  SCR[Football data collectors and scheduled workflows] --> SB
  SB --> FE
  FE --> V[Vercel hosting]
  FE --> FD[Football Dynasty Rust API]
  FD --> DB[(Private fd schema in Supabase)]
```

- **Frontend:** React, Vite, TypeScript, Feature-Sliced Design; route ownership is in `src/app/Router.tsx`.
- **Primary data platform:** the existing Supabase project. Real football data, Alias game data, and Football Dynasty fictional campaign data are separate domains.
- **Backend boundary:** existing features use Supabase RPC/PostgREST and Edge Functions. Football Dynasty has its own Rust/Axum API and private `fd` schema.
- **Hosting:** Vercel hosts the Mini App and the currently configured backend routing. Do not assume a Railway migration is complete unless the deployed service and production routes have been verified.
- **Scheduled collection:** GitHub Actions, Supabase Cron, and collector code. A successful job invocation does not prove that the upstream source returned complete or fresh data.

## 3. Delivery scoreboard

Update this section only from measured evidence. Every metric must include an observation timestamp and a source query, workflow, or dashboard.

| Outcome | Metric | Latest evidence in repository history | Status |
|---|---|---|---|
| Player discovery | Active cards with portraits / total active cards | 17,867 / 27,231 on 2026-11-07 12:50 UTC | Baseline is stale; remeasure |
| Player statistics | `player_season_stat` row count and latest `fetched_at` | 866,057 rows; latest fetch 2026-11-07 13:07 UTC | Collection is active in that snapshot; remeasure |
| Profile enrichment | Queue depth, success, no-data, retryable failures by source | 23,408 jobs on 2026-11-07 13:07 UTC | Transfermarkt had persistent zero-byte HTTP 202 responses; remeasure |
| Forecast quality | Brier score, log loss, calibration, coverage, baseline comparison | No current unified scorecard recorded here | Missing evidence |
| Player awards | Candidate coverage, feature freshness, calibrated probabilities, outcome evaluation | Snapshot tables and pipeline exist; current calibration not verified here | Needs measured evaluation |
| Team competitions | Tournament candidate coverage, calibrated probabilities, outcome evaluation | Snapshot tables and pipeline exist; current calibration not verified here | Needs measured evaluation |
| Reliability | Production release health, failed scheduled jobs, API readiness | Historical snapshots are dated 2026-11-07 | Remeasure before changing priorities |
| Product usage | Active users, game starts/completions, invitations, retention | No current baseline recorded here | Instrument and measure |

**Important:** the numbers above are historical evidence, not claims about today's production state. Never copy them forward as current values. Refresh the scoreboard before planning a data or reliability sprint.

## 4. Product areas and ownership map

| Product area | User outcome | Main entry points | Completion evidence |
|---|---|---|---|
| Home and navigation | Reach a useful football activity quickly | `src/screens/HomeScreen.tsx`, `src/app/Router.tsx` | Main journeys are discoverable; route and deep-link tests pass |
| Football Alias | Create/join a room and finish a multiplayer game | `src/screens`, `src/features/lobby`, game features | Host/guest lifecycle, reconnect, replay, and room expiry pass end-to-end |
| Player cards and profiles | Identify a player and inspect a reliable career record | `src/features/cards`, collection/profile screens | Identity, portrait provenance, career totals, and season totals reconcile |
| Clubs and squads | Inspect club identity, squad, form, and matches | `src/features/clubs`, club screens | Squad source, coverage, match sample size, and timestamps are visible and consistent |
| Matches and competitions | Follow fixtures, results, tables, and tournaments | `src/features/matches`, match/table screens | Fixtures and results reconcile; incomplete coverage is not presented as a full table |
| Statistics and ratings | Compare players on consistent definitions | `src/features/ratings`, statistics screens | One documented metric definition; no season/career mixing or duplicate pipelines |
| Forecasts | Make measurable predictions and learn from outcomes | `src/features/forecast`, `football_scraper/`, forecast tables | Time-correct snapshots, calibrated probabilities, settled outcomes, and benchmark reports |
| Awards and tournament analytics | Estimate likely award winners and competition outcomes | Candidate snapshot tables and forecast pipelines | Pre-event predictions are stored, evaluated out-of-sample, and calibrated |
| Fantasy | Build a team using the same trusted football statistics | `src/features/fantasy`, fantasy screens | Fantasy scoring reconciles to canonical match/player statistics |
| News and digest | Find relevant football stories with clear source attribution | `src/features/digest`, news screens | Source links, timestamps, deduplication, and clear separation of articles from video |
| Amateur football | Create and manage a private amateur league | `src/features/amateur`, `amateur-logo` Edge Function | Telegram identity verification, owner isolation, upload validation |
| Football Dynasty | Play a persistent fictional football dynasty campaign | `src/features/football-dynasty`, `src/screens/FootballDynastyScreen.tsx`, `services/football-dynasty` | Campaign lifecycle, ledger integrity, succession, persistence, and owner isolation |
| Admin and operations | Maintain data and resolve production issues safely | `src/screens/admin`, `docs/operations` | Audited changes, bounded jobs, observable failures, tested rollback |

This is a navigation index, not a promise that every listed area is currently complete. Verify implementation and production state before extending an area.

## 5. Data platform: source of truth and collection

### 5.1 Rules

- Every displayed football fact must have a defined source, identity mapping, observation time, and meaning.
- Never treat a successful HTTP response or queue status as proof that a player, club, squad, or statistic was successfully identified.
- Never replace a verified portrait or statistic with an unverified candidate.
- Keep **career totals**, **season totals**, and **single-match statistics** separate.
- Keep **real-world football entities** separate from fictional Football Dynasty entities.
- A missing value is not zero. An incomplete squad is not a complete squad. A partial set of player appearances is not a full league table.
- Store source provenance and fetch timestamps so stale data can be detected and corrected.

### 5.2 Core data domains

| Domain | Main relations / concepts | Required quality checks |
|---|---|---|
| Player identity and cards | `cards`, `players`, source identity mappings | Duplicate identities, ambiguous matches, active status, portrait provenance |
| Match-level performance | `player_match_stats`, fixtures and match relations | Match identity, player identity, duplicate rows, score and minutes sanity |
| Season performance | `player_season_stat`, season identifiers | Season boundaries, competition scope, team changes, source freshness |
| Clubs and squads | `football_club`, `club_roster`, `soccerwiki_player`, `club_match` | Squad completeness, effective dates, source disagreement, player movement |
| Market estimates | Market-value snapshots and source observations | Comparable dates, currency, age/league/position context, source confidence |
| Awards | `award_candidate_snapshot` and associated evaluation data | Only pre-award inputs; no leakage from future results |
| Team tournaments | `team_tournament_candidate_snapshot` and associated evaluation data | Tournament state, qualification, draw, injuries/availability where supported |
| Forecasts | Prediction snapshots, outcomes, calibration and error records | Timestamped probabilities, settled labels, baselines, calibration by horizon |

### 5.3 Collection pipeline

For each source, track:
1. **Coverage:** how many expected entities or competitions can be identified.
2. **Freshness:** age of the newest successful observation.
3. **Yield:** new verified facts written per run, not just jobs completed.
4. **Quality:** identity match rate, duplicate rate, field validation, and source conflicts.
5. **Cost and failure:** requests, runtime, rate limits, retries, blocked responses, and manual intervention.

A collector is healthy only when it produces net new, identity-verified data at an acceptable cost and freshness. A queue that repeatedly retries an upstream block is not progress.

## 6. Forecasting and analytics standard

All prediction systems must use one evaluation contract.

- Save the exact information available at prediction time.
- Store model version, feature version, prediction horizon, event/competition identity, probabilities, and creation time.
- Do not train or evaluate with information that became available after the prediction timestamp.
- Compare against transparent baselines (for example, market-implied probability where legally and technically available, simple historical frequency, or a naive benchmark).
- Report Brier score and log loss for probabilistic predictions; report calibration by probability bucket and sample size.
- Separate **coverage** (how often the model predicts) from **quality** (how accurate its predictions are).
- For abstaining models, report both quality on covered cases and coverage. Never compare them only on accuracy.
- Evaluate by competition, forecast horizon, season, and sample size. Do not claim superiority from a tiny sample.
- Personal awards and team tournaments must use the same principles but distinct feature sets and target definitions.

**Release gate:** no forecast feature is labelled accurate or calibrated until an out-of-sample evaluation report, sample size, baseline, and calibration result are available.

## 7. Football Dynasty boundary

Football Dynasty is a fictional management simulation inside Sherlock Scholes, not a source of real football statistics.

- Product specification: `docs/football-dynasty/GDD.md`
- Technical architecture: `docs/football-dynasty/ARCHITECTURE.md`
- Current implementation/release notes: `docs/football-dynasty/IMPLEMENTATION_PLAN.md`
- Rust API: `services/football-dynasty/`
- Frontend API and screen: `src/features/football-dynasty/`, `src/screens/FootballDynastyScreen.tsx`
- Persistence: private Supabase `fd` schema, owner-scoped through verified Telegram identity.
- Never write fictional players, clubs, competitions, or match results into the real football catalogue.
- The current implemented slice is campaign creation and a bounded founder/heir succession lifecycle. It is not the full management simulation described in the GDD.

## 8. Football Dynasty — Rust engine workstream

**Architecture decision:** Football Dynasty simulation and authoritative domain rules are implemented in Rust. Frontend code is a client only; TypeScript must not independently calculate match outcomes, finances, contracts, player progression, ownership or succession.

**Current verified repository change:** draft PR [#447](https://github.com/Aloews/sherlock-scholes-/pull/447) now contains the deterministic Rust core, player-aware goal/assist attribution, validated substitutions, persisted campaign rosters, fixture lineups, match events and player match statistics. Due fixtures in the day-based calendar now call the Rust player match simulator instead of deriving scores from SHA-256 bytes. The branch adds a dedicated PostgreSQL-backed Rust CI workflow and mirrors migration 0011 into Supabase migrations. E0 is implemented; E1 and E3 are in integration/testing, not accepted yet. No production migration or deployment is part of this PR.

| Sequence | Engine milestone | Acceptance evidence |
|---|---|---|
| E0 | Pure deterministic match core | Same inputs replay identically; seed changes stream; validated ratings; table reconciliation |
| E1 | Player/squad/tactics | Campaign roster persistence, XI selection, formations, attack/shot/save/miss event chains, scorer/assist attribution, legal substitutions and player match-stat persistence; manager-controlled lineups/tactics UI and discipline/injury event logic remain |
| E2 | Competition/calendar | Deterministic circle-method double round-robin scheduler is implemented and used for new campaign calendars; cups, season rollover, tie-breakers, registration and postponement rules remain |
| E3 | Matchday integration | Due fixtures now route through Rust and persist score, match events, lineups and player stats in the calendar transaction; verify integration/replay/idempotency and production migration before acceptance |
| E4 | Player lifecycle | Pure deterministic training/development, fatigue recovery, match-load, contract-expiry and market-value rules are started. Match-availability helpers now account for dated injury expiry and suspension countdowns (unit tests added); these helpers are not yet wired into persisted campaign match completion. Database-backed training commands, injury/disciplines and contract lifecycle remain |
| E5 | Club finance and transfers | Double-entry ledger, wage budget, transfer negotiation, agent fees, FFP and insolvency |
| E6 | Staff, rivals and dynasty world | AI agents obey the same domain constraints; explainable decisions and append-only history |
| E7 | Scale and release | Benchmarks, load tests, bounded concurrency, migration/replay tests, release candidate smoke tests |

**Release policy:** do not deploy on every PR or commit. Run code quality checks and tests on branches; combine reviewed milestones into release candidates. Vercel build-rate limits are a reason to batch deployments, not to skip validation. Redis and separate worker infrastructure remain deferred until measured bottlenecks justify them.

**Performance acceptance:** record cold and warm API latency, SQL query count per screen/command, simulation CPU time per fixture and per season, memory, and concurrent campaign throughput. Simulation must run in memory from a bounded domain snapshot; persist a completed command in one atomic transaction. Do not claim faster loading until measurements demonstrate it.

### Spatial match simulation and analysis — UI integrated; browser/PostgreSQL acceptance verified in PR #480

- The deterministic Rust match engine emits per-player movement coordinates, pass/tackle events and 10×10 heatmap bins. The fixture-report API is owner-scoped and returns the event protocol, spatial coordinates, team/player labels and saved heatmaps.
- **Player-facing UI is now in main via merged PR #479.** Football Dynasty → Matches includes the league table and fixture list, the selected match score, movement/pass/tackle counters, event filters, coordinate traces, the match event log and per-player heatmap selection. Upcoming fixtures are explicitly marked as not played; the UI does not manufacture an empty/demo match report.
- **PR #480 adds full browser acceptance and a persistence performance fix.** The Chromium test starts the actual Vite frontend and Rust API against an ephemeral PostgreSQL 16 database; creates a campaign, configures training and lineup, advances to matchday, simulates a match, opens the Matches tab in a fresh browser context, checks all visible analysis controls, and reconciles the API telemetry against exact PostgreSQL row counts. The production database and real Telegram identities are not used by this test.
- The previous per-row persistence loop made a separate PostgreSQL round-trip for every spatial and match event (roughly two thousand movement rows per 90-minute match). PR #480 changes this to three set-based `INSERT … UNNEST` writes—spatial events, player heatmaps and match events—inside the existing fixture transaction. A disposable-database acceptance threshold requires a single matchday advance to complete under 30 seconds.
- **Verified disposable-browser result (2026-12-03, CI run #3413 / commit `fcdf1449e52047f041905db9933eb22b758a87d9`):** a 2–2 match was played; matchday advancement took 148 ms; PostgreSQL stored 58 match events, 1,058 spatial events (998 movement, 58 passes, 2 tackles), 28 player heatmap rows with 998 total samples, and 37 player-stat rows. The new browser context rendered the 100-cell heatmap and exercised movement/pass/tackle filters. Main CI and Rust-engine CI passed on this tested head. These numbers come only from the isolated CI database and are not production data.
- **Production state at the 2026-12-03 audit:** two active campaigns, 24 scheduled fixtures, 152 players, 912 lineup rows and 8 teams; zero played fixtures, zero match events, zero spatial-event rows and zero heatmap rows. The two campaign dates are 2026-01-01 and 2046-01-01; their first scheduled matches are 2026-01-03 and 2046-01-06. No production campaign time was advanced by this audit.
- **Model limitation:** this is a deterministic first spatial layer, not a fully realistic ball/possession simulation. It currently uses bounded player movement, a deterministic carrier/nearest-receiver heuristic and a passing-lane interception check. Tactical phases, ball trajectory, dynamic possession, off-ball intent and calibrated movement distributions remain future work.
- **Release blocker:** Vercel Production still points to an older deployment; new deployments are being canceled by the Hobby build-rate limit. Vercel was configured to skip previews for branches without an open PR, while keeping production builds and PR previews enabled. Do not equate the passing CI preview/local browser test with a production release. The match analysis UI is merged into main, but production visibility still requires a successful deploy and a real Telegram-authenticated matchday smoke test.


## 8. Execution priorities

Work in this order. Reorder only when fresh production evidence shows a higher-impact blocker.

### P0 — Restore a reliable shipping and measurement loop

**Outcome:** every week produces a user-visible improvement or a verified data-quality/reliability fix.

- Establish a current production baseline for release health, core journeys, active users, game starts/completions, collection yield, and forecast quality.
- Identify the smallest production blocker that prevents a feature or data pipeline from shipping.
- Keep changes small enough to review and deploy independently.
- Remove stale or contradictory roadmap items; do not keep multiple competing implementations alive.
- Maintain a weekly shipped-outcome log with links to PRs, deployments, tests, and measured impact.

**Exit criteria:** the baseline exists; the top blockers have owners and acceptance tests; the next deliverable can be released without bundling unrelated refactors.

### P1 — Increase the amount of trustworthy football data

**Outcome:** materially more verified player, squad, match, and season data is available to product features.

- Measure coverage gaps by competition, club, season, and player—not only total row counts.
- Prioritise sources by verified yield and reliability. Do not blindly increase request volume against blocked sources.
- Resolve stale leases, retry loops, source-specific failures, identity mismatches, and incomplete squad ingestion.
- Preserve existing verified photos and records; fill missing data without destructive replacement.
- Publish a collection report after each bounded run: attempted, verified new, updated, unchanged, rejected, retryable, and permanently unavailable.

**Exit criteria:** measurable net growth in verified coverage, freshness within an agreed window, and no increase in duplicate or identity-error rates.

### P2 — Unify football statistics and market estimates

**Outcome:** every screen and model uses the same definitions and canonical facts.

- Establish canonical definitions for career totals, season totals, match totals, appearances, minutes, goals, assists, and market-value observations.
- Reconcile source conflicts and team/competition scope.
- Ensure player cards, ratings, fantasy, forecasts, and club screens consume the same canonical layer.
- Add regression tests for known player/club discrepancies before changing production calculations.

**Exit criteria:** agreed discrepancy cases pass; no screen silently substitutes season totals for career totals; every displayed metric has a definition and provenance.

### P3 — Ship calibrated player-award and team-tournament forecasts

**Outcome:** the product can rank plausible winners before an event and show how those predictions performed afterwards.

- Define targets and prediction horizons for each award and tournament.
- Build leakage-safe candidate snapshots from information available at prediction time.
- Produce probability distributions, not unsupported deterministic rankings.
- Backtest by historical season and competition; compare with simple baselines.
- Store final outcomes and publish calibration, Brier score, log loss, coverage, and sample sizes.
- Surface uncertainty and missing data in the UI.

**Exit criteria:** reproducible out-of-sample evaluation and a production monitoring path exist for both personal awards and team competitions.

### P4 — Expand product features from measured demand

**Outcome:** new features increase meaningful usage rather than adding disconnected screens.

- Prioritise features that improve a core journey: play, discover, understand, predict, or contribute.
- Require a one-sentence user problem, a production acceptance path, a data dependency check, and a success metric before implementation.
- Prefer one complete vertical slice over several partially integrated features.
- Defer cosmetic refactors unless they remove a measured usability problem or unblock delivery.

**Exit criteria:** each feature is used by a real user path and has a metric that can confirm or reject its value.

## 9. Definition of done

A task is done only when all applicable items are true:

- [ ] User outcome and acceptance criteria are explicit.
- [ ] Existing code, data, and production behaviour were inspected before changes.
- [ ] One canonical implementation is used; no parallel duplicate pipeline was added.
- [ ] Authorization, ownership, and data provenance are enforced server-side.
- [ ] Tests cover success, failure, boundary, and regression cases.
- [ ] Relevant CI checks pass on the exact commit being released.
- [ ] Deployment is verified against the intended commit and production URL.
- [ ] Critical user journey is smoke-tested in the real Telegram Mini App.
- [ ] Data freshness, collection yield, or feature usage is measured where relevant.
- [ ] Documentation reflects the deployed code, not an intended future state.

Do not report a task as complete based only on code being merged, a workflow being green, or a deployment being marked ready.

## 10. Repository navigation

| Need | Start here |
|---|---|
| Route registration and app shell | `src/app/Router.tsx`, `src/app/` |
| Screens | `src/screens/` |
| Domain features and API clients | `src/features/` |
| Shared UI, hooks, utilities | `src/shared/` |
| Supabase schema and migrations | `supabase/migrations/` |
| Edge Functions | `supabase/functions/` |
| Football data collection and analytics | `football_scraper/`, `scripts/`, `docs/*.py` |
| Rust Football Dynasty service | `services/football-dynasty/` |
| Product specification | `docs/football-dynasty/GDD.md`, feature-specific specs |
| Technical constraints | `docs/ARCHITECTURE.md` |
| Content rights and attribution | `docs/CONTENT_RIGHTS.md` |
| Historical production investigations | `docs/archive/MAP-2026-11-11-pre-outcome-rewrite.md` |

Do not scan the entire repository by default. Start with the relevant entry point, feature API, database contract, and tests. Expand the search only when the code contradicts this map or a dependency is not listed.

## 11. AI agent as an implementation partner

The AI assistant is an active engineering contributor, not a review-only gate. Its responsibility is to help move work from a verified requirement to a working, tested deliverable.

### 11.1 What the assistant can do

- **Understand and plan:** inspect the relevant repository code, project map, specifications, migrations, open issues/PRs, CI results, deployment configuration, and available operational evidence; identify dependencies, risks, and acceptance criteria.
- **Design:** propose and refine architecture, API contracts, database schemas, data models, user flows, error handling, security boundaries, and rollout/rollback plans.
- **Implement:** write and edit application code, SQL migrations, tests, scripts, configuration, and documentation; refactor existing code; fix compiler, lint, test, integration, and runtime failures; update the project map when the operating model or architecture changes.
- **Work across the stack:** contribute to the React/TypeScript frontend, Rust/Axum services, Python tooling and collectors, PostgreSQL/Supabase, Edge Functions, CI workflows, and deployment configuration where the repository and connected tools provide access.
- **Verify:** run or trigger the checks available in the current environment, inspect their actual logs and outputs, review diffs, trace failures to root causes, and repeat the fix-and-test cycle.
- **Deliver:** create branches and commits, prepare pull requests, review CI, and verify deployments when the required repository/hosting access and explicit release authorization are available.

### 11.2 The assistant owns the result; models and agents are tools

- The assistant remains responsible for the technical direction, integration, review, and truthful completion report.
- Starimg models (including Fable 5.2) and other coding agents may be used to accelerate bounded implementation tasks. They are optional workers, not the only way work can be completed.
- If a model produces malformed code, stale-context patches, incomplete files, or failing tests, the assistant must diagnose the failure and may rewrite the affected code directly using the available repository tools or execution environment. It must not endlessly resubmit the same failed patch.
- Generated code is untrusted until it is integrated, reviewed, and passes the relevant checks. A model's claim that work is complete is not evidence.
- Delegate only tasks with explicit file scope, acceptance criteria, constraints, and verification commands. Keep the main implementation coherent; do not allow multiple agents to overwrite the same files concurrently.

### 11.3 Execution and safety boundaries

- Prefer completing the implementation in the current working branch and delivering a reviewable PR over sending the user a checklist of manual coding steps.
- If direct shell execution is unavailable, use the connected repository/CI/hosting tools that can perform the required work. State any capability gap precisely; do not pretend that a command was run.
- Never expose secrets in source, logs, commits, prompts, or reports. Use configured secret stores and verify secret presence without printing secret values.
- Do not apply production migrations, modify production data, merge PRs, incur paid usage, or deploy product changes unless the user has authorized that action. Read-only inspection and isolated test environments should be preferred.
- If an external dependency or permission genuinely blocks implementation, identify the exact blocker and the smallest action needed; continue all independent work instead of stopping at an audit.
- The final report must distinguish implemented changes, verified checks, unverified items, and production impact. Never call a task complete while required checks are failing or unavailable.

## 12. Working agreement for AI agents and contributors

1. Read this map and the relevant feature specification before implementation.
2. Inspect the current branch, open PRs, CI, migrations, production state, and recent deployments before changing anything.
3. State the expected user outcome and acceptance criteria in the PR.
4. Implement the smallest complete vertical slice.
5. Run targeted tests first, then required repository checks.
6. Inspect the actual diff and test output; fix failures rather than explaining them away.
7. Verify production behaviour and data impact after deployment.
8. Update this map only when architecture, ownership, a release gate, or a measured priority changes. Do not append routine audit logs here.
9. Put dated investigations, raw counts, incident timelines, and detailed query output in a dedicated operational report under `docs/archive/` or `docs/operations/`.
10. Never invent metrics, claim unverified deployment success, weaken tests to get a green check, or delete production data to make a dashboard look healthy.

## 13. Immediate next deliverables

These are the next outcomes to prove—not a promise that work is already complete:

1. **Fresh baseline:** remeasure production deployment, key user journeys, player/photo/stat coverage, collection yield, cron and GitHub workflow failures, and database capacity.
2. **Data recovery plan:** turn the largest verified collection gaps into bounded, source-specific fixes with measurable net-new data targets.
3. **Canonical analytics contract:** document and test the shared definitions used by cards, ratings, fantasy, player awards, and team tournament forecasts.
4. **Forecast evaluation report:** produce the first leakage-safe, out-of-sample scorecard for individual awards and team competitions.
5. **Feature delivery cadence:** ship one complete, measurable user-facing vertical slice at a time; do not let infrastructure cleanup consume the entire release cycle.

**Priority rule:** if a task does not improve a user journey, increase verified data coverage/freshness, improve measured prediction quality, or remove a demonstrated production blocker, it is not a top-priority task.


## Verified issue work — 2026-11-14

- Issue #418 root cause: the lobby's `RoomDeckPanel` built squad options from the full squad list, ignored the selected league filter, and changed the league without reconciling selected clubs. The deck picker filtered teams but did not share a canonical sort.
- Fix in the current branch: one shared helper filters the union of selected canonical leagues, sorts by the fixed `DECK_LEAGUES` order and stable squad-name/key tie-breaks, and preserves only selected club keys still available. Both the lobby and deck picker use it.
- Regression coverage: union and single-league filtering, stable ordering, stale persisted club cleanup, and preserving a valid selected club. Awaiting CI on PR #423.



## Branch divergence incident and prevention — 2026-11-19

- **Incident:** the agent-work branch associated with PR #440 was measured as diverging from `main` by 151 commits. The branch was not safe to merge wholesale: its history could contain unrelated work and obscure the actual agent changes.
- **Decision:** do not merge PR #440 as-is and do not create a merge commit that imports its unrelated history. Extract only reviewed, necessary commits/files onto a branch created from the current `main`, or recreate the bounded change from scratch.
- **Mandatory preflight for every agent/feature branch:** record base SHA, branch HEAD, merge-base, ahead/behind counts and changed-file summary before work starts and again before PR creation/merge. Compare against the latest protected `main`, not a stale local base.
- **Divergence policy:** if a branch is behind `main` by more than 20 commits, stop implementation and synchronize/rebase from the latest `main` before continuing. If it is more than 50 commits divergent, or contains unexplained unrelated history, quarantine it: no direct merge; perform a reviewed selective transplant onto a fresh branch from `main`.
- **Merge gate:** require zero unexplained merge conflicts, an explicit reviewed diff against current `main`, passing required CI on the exact candidate SHA, and independent confirmation that only intended files/commits are included. A green CI run on a stale or unrelated branch does not authorize merge.
- **Ownership:** the orchestrator must enforce these checks automatically before dispatch, PR creation and merge. A missing comparison or failed check is a hard stop, not a warning.
- **Current status:** policy recorded; automated enforcement is not yet implemented or verified. PR #440 remains unmerged. Do not report the guard as active until code and regression tests exist.


## Football Dynasty visibility defect — 2026-11-19

- **Verified root cause:** src/screens/HomeScreen.tsx gated the Football Dynasty home entry on import.meta.env.VITE_FD_API_URL. When the variable was unset, the game entry was not rendered.
- **Contradictory existing contract:** src/features/football-dynasty/api.ts already falls back to window.location.origin, and vercel.json already routes /api/v1/* and /health/* to the football_dynasty service. The menu gate therefore incorrectly hid a same-origin deployment.
- **Correction committed directly to main:** removed the environment-variable gate; the Football Dynasty entry now renders alongside the Alias entry. Commit: 6354f545d7be80887aa58856c40bfdfbb20f81e8.
- **Verification still required:** exact-commit CI, production deployment of this commit, browser-visible home entry, /health/live, /health/ready, and authenticated campaign lifecycle. A READY frontend deployment alone does not prove the Rust container is running.
- **Known production evidence at investigation time:** Vercel reported three Application exited with code 1 runtime errors for the container, last seen 2026-11-18 20:00:58 UTC. Runtime log retrieval was unavailable because the Hobby plan retention window rejected the query. Root cause of the container exits remains unverified; do not describe the API as connected/healthy until readiness and an authenticated campaign request succeed.
- **Release gate:** do not mark Football Dynasty production-ready based on source presence, a frontend build, or a READY deployment alone. Record the exact deployed SHA and direct endpoint/smoke-test evidence.


## Football Dynasty — playable product and interface priority — 2026-11-19

**Product truth / current baseline (verified from main):**
- The current GDD defines Football Dynasty as a fictional-world, long-running football dynasty strategy game. The intended core loop spans family, club ownership/management, seasons, finances, rivals, succession and a persistent chronicle.
- The current Rust API exposes campaign list/create/read, heir creation, bounded time advance and succession preview/execute. The campaign response includes a chronicle collection, but the inspected API contract does not expose a player-facing event inbox, event-choice resolution, fixtures/matchday interaction, transfer market, club operations, rival actions or a season calendar.
- The current React screen is a thin campaign-management surface: campaign list/create, current campaign data, heir creation, time advance and succession. It is not yet the complete game interface described in the GDD.
- Therefore, do not present the engine or the existing screen as a complete game. Until real event generation and resolution are implemented and verified, the game has no proven playable event loop. Do not fill the interface with fabricated events or decorative fake activity.

**P0 — deliver an attractive, fast, event-led game interface before expanding simulation breadth.**

The first screen after opening a campaign must immediately communicate: who the player is, which dynasty they lead, which club they control, what is happening in the world, what needs a decision, and what happens next. The visual direction must feel like a premium football-management / grand-strategy product, not an admin panel or a developer demo. Use the Sherlock Scholes design system and responsive Telegram Mini App constraints.

Required information architecture:
1. **Dynasty home / command centre:** dynasty identity and crest, current leader and heir, year/season, club status, treasury and financial trend, reputation/prestige, compact world status, next match/important date, and a clear primary action.
2. **Events inbox:** chronological, prioritised event cards with source, involved characters/clubs, urgency/deadline, concise context, consequences preview and meaningful choices. Unread / pending / resolved states must be persisted. Every choice must call a real server-side transition and appear in the chronicle.
3. **Club hub:** squad, management/staff, club finances, facilities, reputation, performance and ownership/control. Display only fields backed by stored game state.
4. **Season & match centre:** calendar, fixtures, results, league table, upcoming match and match report. The first release can use the GDD's bounded season simulation; a full tactical match engine is not required.
5. **People & dynasty:** family tree, character profiles, relationships, heir/succession state, appointments and relevant personal events.
6. **Transfers & contracts:** available players, contract status, bids/offers, budget impact and server-validated transactions. Do not expose a non-functional transfer-market screen as if it works.
7. **Finances & assets:** distinct personal, family/holding and club balances; revenue/cost breakdown; recent journal entries; liabilities and warnings.
8. **World, rivals & chronicle:** rival dynasties, competition/world context, significant actions and an immutable campaign history.

**Event system is a release blocker, not optional polish:**
- Define a typed event catalogue and event lifecycle: generated → eligible → pending → choice submitted → resolved/expired → chronicle entry.
- Persist event payload, campaign, actor/targets, created game date, deadline, allowed choices, status, idempotency key and resolution result.
- Generate events from deterministic game rules and actual campaign state; enforce eligibility, cooldowns and duplicate prevention. AI may propose narrative/context only; it cannot authoritatively mutate game state or invent facts.
- Provide server-side event list/detail/resolve contracts with ownership checks, validation, atomic state transition and audit/chronicle write.
- Start with a small coherent event set that creates a meaningful loop (club crisis/opportunity, staff/contract decision, transfer offer, family/relationship event, rival action, matchday outcome). Expand only after each event type has persistence, resolution tests and visible consequences.
- Empty event inbox must have an honest designed empty state and a clear next action; never imply that events are occurring when none are persisted.

**Performance and perceived-speed requirements:**
- Measure cold open, campaign list, campaign detail and each mutation separately. Record p50/p95 latency and request counts against a representative generated world; do not use unmeasured claims such as "fast".
- Set explicit initial targets: app shell and cached campaign shell become interactive within 2 seconds on a representative mobile connection; cached dashboard paints immediately while fresh data loads; ordinary read endpoints p95 ≤ 500 ms and event/choice mutations p95 ≤ 1 second under the agreed test load. If the environment cannot meet a target, publish the measured result and identify the bottleneck.
- Do not block the whole screen on sequential requests. Load shell, campaign summary and critical status first; lazy-load secondary tabs and long histories.
- Use skeletons matching final layout, stable cached data with visible freshness, optimistic updates only for reversible/non-authoritative presentation, and clear per-action pending/error/retry states. Never show a successful state before the server confirms a mutation.
- Profile Rust queries, indexes, serialization and world/tick generation. Bound work per request; move expensive world generation and simulation to durable background jobs with progress/checkpoints rather than holding the UI behind a long synchronous request.
- Add request IDs, server timings and safe diagnostics. Do not log Telegram initData, credentials or personal data.

**Implementation sequence / exit gates:**
1. **P0.1 — product baseline:** map every current screen/API/database capability to implemented, partial or absent; record a real campaign trace and baseline latency. No feature is counted from a type/interface or mock.
2. **P0.2 — interface foundation:** build the responsive command-centre shell, navigation, visual hierarchy, reusable event cards, skeleton/empty/error states and mobile interaction patterns using real campaign data.
3. **P0.3 — persistent event vertical slice:** implement event schema, deterministic generation, inbox, one complete event-choice flow, atomic resolution and chronicle; verify reload and duplicate-submit behaviour.
4. **P0.4 — season loop:** add persisted season/calendar/fixtures/results/table and one matchday outcome that can generate follow-up events. Verify table arithmetic and reload consistency.
5. **P0.5 — club and dynasty decisions:** connect real staff/contracts/club finance/family/succession data to actionable screens and server-side commands.
6. **P0.6 — performance hardening:** profile representative campaigns, remove N+1/sequential fetches, add indexes/cache/background work where measurements justify them, and pass the latency targets or document measured exceptions.
7. **P0.7 — release proof:** exact-SHA CI; API integration tests; event lifecycle and ownership tests; browser/mobile smoke test in Telegram Mini App; cold/warm performance report; production endpoint and deployed-SHA verification.

**Acceptance criteria for calling it a game rather than an engine demo:**
- A new player can create/resume a campaign and understand their current position without reading documentation.
- The dashboard is populated only by persisted game state and gives at least one meaningful next action.
- At least one event is generated from real campaign conditions, shown in the inbox, resolved by a player choice, changes authoritative state, and appears in the chronicle after reload.
- A season can advance through fixtures/results and reconcile to a correct table; the matchday outcome feeds the event/chronicle loop.
- Core navigation works on narrow Telegram mobile screens with no dead-end or placeholder tabs presented as finished features.
- Loading, stale-data, empty, failure, retry and mutation-pending states are designed and tested; slow simulation does not freeze the entire interface.
- Performance targets are measured on the exact release candidate, not inferred from local development.
- All visible numbers and narrative claims have a source in persisted campaign state. No fabricated events, fake activity, placeholder metrics or success messages.

**Status:** this section records the required product direction and delivery gates. It does not claim that the event system, complete interface, season loop or performance targets are implemented. The verified current baseline remains a limited campaign engine and thin screen; event generation/resolution and a full user-facing game experience remain outstanding.


**Time progression and event cadence — required design correction (2026-11-19):**
- The previous idea of advancing the world in 1–10 year jumps is not an acceptable primary gameplay loop. Large time skips may exist only as an explicit optional fast-forward / simulation tool, with a preview of skipped periods and generated consequences.
- Use AnyWorld's publicly described *turn-by-turn living-world principle* as a reference, not as a claim that its internal implementation is known: player actions advance the lived timeline; the world and NPCs continue to evolve; seasons, ageing, relationships and consequences persist; returning after time away reveals changes. AnyWorld describes a life changing turn by turn and characters remembering actions across time. <https://anyworldgame.com/> <https://play.google.com/store/apps/details?id=com.anyworldgame.app>
- Football Dynasty must have a continuous in-game calendar with meaningful small increments. Every consequential player command consumes an explicit duration appropriate to the action (for example: review inbox / inspect squad = no or negligible time; negotiate = hours or days; training block = days; scouting trip = days/weeks; transfer negotiation = days/weeks; matchday = one matchday; board/club planning = days). Show the exact game date before and after each time-consuming action.
- The simulation must process due world activity on every time tick, not only on decade advances: fixtures and matchdays; training and player development; fatigue/injuries/recovery; contract and transfer windows/deadlines; finances/wages/income; board confidence and club objectives; family/character ageing and life events; rival club decisions; news and event eligibility. Each subsystem must be bounded, deterministic where possible, persisted, and resumable.
- Event cadence is state- and time-driven, not “one event per 10 years” and not a fixed spam timer. Evaluate event triggers at every relevant tick and on domain transitions (match result, injury, contract expiry, transfer offer, financial threshold, board action, family milestone, rival action). Use per-event cooldowns, eligibility, deduplication and priority so the player sees a steady, believable flow of relevant developments without arbitrary event flooding. Important events should be generated immediately when their triggering condition occurs; lower-priority news may be batched into a daily/weekly digest.
- Define game-time scale and expose it clearly in UI (current date, season/week, next fixture/deadline, time cost of each action). Support pause between player actions: the world should not silently consume large stretches of game time merely because the user closes the app. If background progression is later introduced, make its rate explicit and opt-in/configurable.
- Use a persisted simulation clock and ordered tick processor with idempotent jobs/checkpoints. Advancing time must process all due transitions in chronological order, avoid duplicate events on retries, and write the resulting events/chronicle entries in the same transaction or through an outbox-safe workflow. Long simulation batches run asynchronously with visible progress; the UI remains responsive.
- Do not equate a user action with a ten-year skip. Normal play should feel like managing a living club and family through days, weeks, matchdays and seasons; decades pass only through many deliberate actions or an explicitly selected fast-forward.
- Acceptance tests: one-day, one-week and one-month advances process all due systems; a match action advances to the correct matchday and creates its result/event chain; an action with zero time cost does not move the clock; deadlines and injuries trigger at the right date; retrying a tick creates no duplicate events or financial entries; closing/reopening the app does not lose or unexpectedly advance game time; a long fast-forward reports every skipped match/deadline and resulting major event.


## Football Dynasty — first calendar/event vertical slice — 2026-11-19

**Implemented on `main` (source changes committed):**
- Added `game_date` to the campaign record and a private, owner-scoped `fd.game_events` inbox with pending/resolved/expired lifecycle, typed event metadata, choices, resolution payload and unique campaign event key.
- Added Rust simulation routes: day-based calendar advancement (1–31 days per command), event inbox retrieval and server-side event resolution. Mutations use the existing idempotency receipt table; campaign rows are locked during time advancement; duplicate weekly event generation is blocked by a unique campaign/event key.
- The day processor increments living characters on 1 January, stops at the founder's age-90 boundary, records the death and succession state, and creates at most one club-review event per ISO week. Event choices apply a persisted club reputation or dynasty prestige change and append a chronicle record.
- Added the campaign date to the API response and connected the Telegram UI to show the date, advance seven days, display pending/resolved event cards and submit choices.
- Added an integration-test path to the existing PostgreSQL lifecycle test for a seven-day tick, weekly event generation, inbox retrieval and choice resolution.
- Added service migration `0005_game_clock_events.sql` and mirrored the migration into `supabase/migrations/20261119120000_football_dynasty_game_clock_events.sql`; documented the new API and time model in the service README and GDD.

**Relevant commits:** `3122b7d` (service migration), `2f0d586` (simulation engine), `5f36c92` (routes), `456346b` (campaign date), `7e0f1f7` (client API), `db77e0d` (UI), `ac255d5` (integration-test extension), `850059b` (Supabase migration), `2e54d59` (API docs), `5fe12f2` (GDD).

**Verification status / limitations (do not overstate):**
- GitHub source read-back confirmed the new files and route wiring. The integration test has been authored but no GitHub Actions run or passing test result is currently available for these direct-to-main commits. The combined GitHub status returned no checks for the test commit; Vercel production deployments created by the successive commits were still queued at the last inspection.
- The Supabase migration file is committed but has **not** been applied to the production database. The new event/calendar API therefore must not be represented as production-ready until the migration is applied through the controlled database migration path and the deployed API is verified against it.
- This is a first playable vertical slice, not the full AnyWorld-like simulation. The only generated recurring event is the weekly club review. Fixtures, matchday outcomes, training, fatigue/injuries, contracts/transfers, financial schedules, autonomous rivals, family milestones and contextual event chains are still unimplemented. The weekly choice consequences are intentionally limited to persisted club reputation or dynasty prestige.
- The legacy year-based `/advance` endpoint remains for compatibility with the existing lifecycle test; the player-facing UI no longer calls it. Remove or formally deprecate that endpoint only after migrating the remaining callers/tests.
- No measured latency, successful production migration, successful Rust build, passing integration test, or production deployment is claimed.

**Next required gates:**
1. Run Rust formatting, compile and the PostgreSQL integration suite against the exact main SHA; repair all failures.
2. Apply the Supabase migration through the approved production migration process, then verify schema, grants and RLS as the restricted runtime role.
3. Verify the exact production deployment SHA and health; exercise calendar advance, event list, event choice, reload and idempotent replay using a real Telegram session.
4. Replace the weekly placeholder cadence with domain-triggered event families and a real football season/matchday loop. Add acceptance tests for zero-time actions, one-day/week/month progression, deadline ordering, birthday/death boundary, retry safety and no offline time drift.


**Calendar interaction refinement — 2026-11-19:** the Telegram screen now offers explicit 1-day, 7-day and 30-day steps; no automatic offline progression. The PostgreSQL integration scenario was extended to assert a one-day tick creates no weekly event, the following six days cross the Monday trigger exactly once, and a 30-day tick creates four weekly reviews. These assertions are authored, not yet executed in CI.


## Football Dynasty — event deadlines and migration verification — 2026-11-19

- Added `expires_on` to persisted events, backfilled existing rows, constrained deadlines to be on/after event date, and indexed pending event expiry.
- Weekly club-review events remain actionable through Sunday; crossing into the next week changes unresolved events to `expired`. Expired events are retained in the inbox and cannot be resolved. The API returns expiry dates and the Telegram UI shows deadlines and an explicit expired state.
- The day-advance response now reports the number of events expired during the step. The lifecycle test asserts three pending weekly events expire during the 30-day advance.
- Hardened CI: the Rust workflow now applies the Supabase calendar/events migration and deadline migration before the RLS checks; the owner-isolation test checks that another Telegram owner cannot read or insert events; expected FD table count is 13. The workflow path filters include both Supabase migrations.
- Service and Supabase deadline migrations were read back and their contents match exactly. No production database migration or production deployment is claimed.
- **Verification remains pending:** GitHub Actions run results are not yet visible through the connected workflow-run lookup; the latest Vercel deployment remains subject to its own queue. Do not call Rust build, PostgreSQL tests, RLS tests or production event flow passed until actual run output is available.


**Legacy time-jump removal — 2026-11-19:**
- The old year-based advance handler no longer mutates campaign state; the route returns `409 use_day_based_calendar`. The obsolete years-based request/result types and frontend client method were removed.
- Lifecycle tests no longer simulate decades through the old route. They set controlled fixture dates and verify founder and successor deaths by advancing exactly one calendar day across 1 January; the legacy route is asserted to reject.
- The test also verifies weekly event expiry after missed deadlines. This is source-level test coverage; no passing CI run is claimed yet.


**Deadline edge cases and calendar-only progression — 2026-11-19:**
- Event expiry is processed at the start of each simulated day, before annual birthday and succession checks. Pending decisions therefore cannot survive beyond their deadline merely because the founder dies on that date.
- Added an integration assertion that resolving an expired event returns `409`.
- Removed the years-based mutating handler, request/result types and frontend client method. The old URL remains as a migration response returning `409 use_day_based_calendar`; it cannot skip weekly events or desynchronize `game_date`.
- Lifecycle coverage now crosses both founder and successor age-90 boundaries by advancing exactly one day from 31 December to 1 January. Fixture-only age/date setup is not part of player-facing gameplay.


## Football Dynasty — launch events, match simulation and game interface — 2026-11-19

**Implemented on main:**
- New campaigns now receive three persisted launch decisions in the same transaction as campaign creation. Existing campaigns with an empty inbox are backfilled when the event inbox is first opened; the production campaign was also seeded directly so the inbox is populated immediately after the updated frontend/API deploys.
- Replaced the introductory title/subtitle block with a compact game navigation. The interface now separates Club, Matches, Events and Dynasty; the explanatory headers requested for later authoring are not included. The event cards show the persisted event title/body rather than repeating a generic weekly-review description.
- Added a six-matchday, four-team fictional league season (12 persisted fixtures, double round-robin). New campaigns seed the schedule; migration 0007 backfills it for existing campaigns.
- The day processor resolves due fixtures deterministically from campaign seed + fixture identity, persists scores, and records match reports in both the chronicle and event inbox. Match reports are informational resolved events; no fabricated player choices are attached.
- Added GET /api/v1/campaigns/{campaign_id}/season, returning persisted fixtures and a standings table calculated from played results. Added the match centre UI with fixtures, scores, W/D/L and points.
- Extended the lifecycle integration test for campaign launch events, matchday processing and final fixture completion. Extended RLS checks to the season-fixture table and updated CI to apply migration 0006.

**Production database evidence (2026-11-19):**
- Supabase project konoavrduynecxblqfvq was ACTIVE_HEALTHY.
- Previously missing calendar/events migrations 0004 and 0005 were applied successfully, followed by 0006_season_fixtures.
- Existing production campaign was backfilled with three launch events and 12 season fixtures. Read-only verification returned: 1 campaign, 3 persisted events, 12 persisted fixtures, 0 fd tables with RLS disabled.
- These database changes are confirmed. The Vercel frontend/API deployment and a real Telegram play-through are still separate release gates.

**Not claimed:** Rust/TypeScript builds, integration tests, RLS SQL tests, Vercel production deployment or in-game browser smoke tests have not been run/confirmed in this session. The match engine is a bounded deterministic score generator, not a tactical football simulation. The current season is a six-matchday foundation; season rollover, squad/player progression, injuries, contracts, transfers, staff and rival autonomy remain future work.


**Event variety and financial consequences — 2026-11-19:**
- Weekly event cadence now rotates among board review, sponsor approach, supporter meeting and rival scouting report, with one idempotent event per ISO week.
- Sponsor acceptance posts a balanced €250,000 double-entry transaction to the club cash and sponsorship revenue accounts. Other event choices change club reputation or dynasty prestige by explicit amounts.
- Lifecycle coverage now includes a sponsor choice and asserts the cash-account total after the ledger posting. The test source is updated but the CI run remains queued; no pass is claimed.


**Existing campaign calendar alignment — 2026-11-19:**
- The production campaign was already at `current_year=2046`, `game_date=2046-01-01`; the first fixture backfill had incorrectly hard-coded 2026. This would have left the match centre empty because the season endpoint reads the campaign year.
- Corrected campaign creation and service migration 0007 to derive season year and match dates from `fd.campaigns.current_year` and `game_date`; the score seed now uses each fixture's `season_year`.
- Applied Supabase migration 20261119150000 to realign the existing 12 fixtures to the campaign's current year and next Saturday. Production read-back confirms 12 fixtures in 2046, dates 2046-01-06 through 2046-02-10, and 3 pending launch events.
- New campaign calendars now use the next Saturday relative to their own game date; this avoids assumptions about a fixed start year or weekday.


**Rust formatting repair — 2026-11-19:** Exact-head Rust CI exposed formatting-only diffs in the Football Dynasty HTTP, module, simulation and lifecycle-test files. A guarded main-branch CI step is being used to apply rustfmt to `services/football-dynasty/` only, then re-run the normal formatting, Clippy, test and RLS checks. No behavior change is intended.





**Competition and player lifecycle domain — 2026-11-19 (PR #447, validation pending):**
- Added a pure circle-method round-robin scheduler with home/away balancing, return legs, odd-team byes, duplicate-team validation and matchday bounds. New campaigns use it to generate their fixture calendar from persisted team IDs rather than a hard-coded twelve-row schedule.
- Added pure player-career rules for potential-capped training gains, intensity/fatigue trade-offs, recovery, match appearances and statistics, suspension counters, contract expiry and transparent heuristic market-value estimates.
- The lifecycle module is not yet wired to player-facing training commands or a full calendar-driven career processor. Its rules are unit-tested in source; current-head CI is the acceptance gate.


**Rust player-match integration — 2026-11-19 (PR #447, validation pending):**
- Added campaign-scoped team and player tables with player attributes, potential, wage, market value, contracts, fatigue, morale, injury and suspension dates; added team tactics, fixture lineup snapshots, match event records and player match-stat records.
- Existing fixture names are migrated to stable team IDs. A campaign seeding function creates persisted 19-player fictional squads for the player club and three fictional rivals, with two goalkeepers and position-balanced rosters. These are campaign-generated fictional players, not verified real-world club rosters.
- The Rust player match simulator attributes goals to scorers and optional assists, supports up to five position-compatible substitutions, updates fatigue during play, and emits an ordered event stream.
- Calendar fixture resolution now loads the campaign's persisted player roster, selects an eligible XI using the team's tactical formation, performs bounded manager substitutions, runs Rust simulation and writes score, events, appearances, goals, assists, ratings and fatigue inside the same transaction.
- Added a fixture match-report API with player/team names, plus lifecycle assertions for scorer attribution, six substitutions across both sides, and reconciled player goal totals.
- Added PostgreSQL service container to Rust CI because the lifecycle test runs the complete migration chain; added service/Supabase migration parity check.
- **Not yet accepted:** latest CI for the current branch is queued/running. The preceding run compiled the Rust crate and passed 18 unit tests, but the lifecycle test exposed an outdated expiry assertion (the event was explicitly resolved before the tick); that assertion was corrected. No successful current-head run, production migration, production deployment, real Telegram play-through or performance benchmark is claimed.

## Project accounting — time, tokens and operating costs — 2026-11-19

- Added `docs/PROJECT_ACCOUNTING.md` as the append-only accounting ledger for engineering time, agent usage, failed/retried generations, reviews, CI, infrastructure and monetary spend.
- Each task must separate queue time from active phase durations; track Architect, Implementer, retries, Reviewer, CI and deployment independently. Failed attempts count toward delivery cost.
- Capture provider-reported usage per request and aggregate by model: input/output/cache tokens, request count and provider request ID. Never store prompts, completions or credentials in the ledger.
- Record Railway, Supabase, Vercel, storage, domains and external APIs separately by billing period. Monetary amounts require verified invoices or exact rate cards; otherwise retain `unknown`.
- A token top-up is budget/credit, not consumption. The user-reported Starimg top-up of 25,000,000 tokens is recorded as an unverified credit; actual consumption, remaining balance and monetary equivalent are currently unknown.
- Initial agent-cost record includes the failed issue #441 retry: observed worker window 10:36:36Z–10:41:07Z (~4m31s elapsed), architect handoff, two implementation attempts and review start. Provider token usage was not present in the persisted failure comment, so usage and monetary cost remain unknown. No accepted PR or production change resulted.
- This baseline explicitly excludes unmeasured human/assistant time and unverified infrastructure charges. Future task records must append actual metrics and link evidence.
- Do not produce a project-completion percentage from token budget. Forecast delivery from accepted backlog items, measured throughput, actual token burn and infrastructure spend, with confidence ranges.


**Accounting automation backlog:**
- Instrument both implementer and reviewer worker roles to persist one task ledger record per invocation, including queue/start/end timestamps, phase durations, selected model, request IDs, provider-reported input/output/cache tokens, retries, failure category, and PR/commit/CI outcome.
- Persist usage even when the task fails before opening a PR; do not rely only on a success log or in-memory list. The task record must survive worker restart and be queryable by project/task/date.
- Add infrastructure cost imports or explicit manual invoice entries for Railway, Supabase, Vercel and external services. Never estimate provider charges without a verified rate card or billing export.
- Add reconciliation checks for missing usage, duplicate task records, negative durations, missing model IDs and task runs with no terminal outcome. Report missing measurements as unknown, not zero.
- Acceptance: a deliberately failed test task still produces a durable record with all provider usage received before failure; a successful task records architect, implementation, retry, reviewer and CI phases separately; aggregate reports reconcile to provider usage exports for the same period.


**Football Dynasty retry accounting — 2026-11-19:** Issue #441 comment 7006805718 completed with failure at 10:50:25Z. Observed worker window 10:43:53–10:50:25Z (~6m32s elapsed). Starimg reported 7 calls, 14,757 input tokens, 56,778 output tokens, 71,535 total tokens and 282,176 cache-creation input tokens. Monetary cost remains unknown because the exact rate card was not verified. Work reached the existing screen, API client and lifecycle test, but the docs/MAP.md edit failed after three attempts (one HTTP 503 and subsequent patch-context failures); no PR or production change resulted. Full record: docs/PROJECT_ACCOUNTING.md.


**Agent execution interruption — 2026-11-19:** After narrowing issue #441 to the existing screen, API client and lifecycle test, the Railway worker picked up comment 7006979375, completed Architect handoff and began the screen implementation unit. The last available log is 10:52:53Z; no terminal task report, PR or accepted code change was observed. Token usage is unknown. The worker briefly selected an obsolete `/ai` comment on issue #392 before the service was redeployed; that unrelated attempt was interrupted and its usage is also unknown. Full accounting entry: docs/PROJECT_ACCOUNTING.md. Do not count either attempt as delivered work.


## Football Dynasty — systemic simulation roadmap — 2026-11-20

- Added a deterministic player-execution layer: fatigue reduces effective attributes; morale applies a smaller bounded modifier; pressing has a stamina-cost function. These are pure rules and have unit tests in source.
- Research basis: official FM27 feature material describes Hawk-Eye-informed movement, attribute-linked skill expression, tactical tweaks, speed/acceleration improvements, heat maps and action zones. Official S.T.A.L.K.E.R. 2 material describes A-Life 2.0 as a persistent ecosystem of factions that migrate, fight and capture/lose locations; its Update 2.1 adds configurable simulation visibility distance. GTA VI reporting describes runtime animation retargeting, localized weather and police knowledge systems; only transferable systemic principles are considered here.
- Planned next: tactical phases/opponent adaptation; event-backed pitch zones and heat maps; autonomous rival-club agents; full-vs-aggregate simulation LOD; persistent consequences and calibration benchmarks.
- No GTA/RAGE, Unreal Engine, Hawk-Eye or Football Manager proprietary code/assets are copied. This project remains a server-side Rust simulation, not a graphics engine.
- Validation for this increment is pending CI on the exact commit; no performance or realism benchmark is claimed.


**Spatial match core — 2026-11-20:**
- Added deterministic normalized pitch geometry, 9 pitch zones, bounded movement, pressure radius, passing-lane intersection and 10×10 event heatmap aggregation in `services/football-dynasty/src/spatial.rs`.
- Unit tests cover coordinate bounds/zones, movement bounds, heatmap counts/peak, pressure and passing-lane geometry, and distance symmetry.
- CI on commit `a6c37c3` exposed a pre-existing formatting debt across 12 Rust source/test files (including legacy API, auth, squad and lifecycle files); formatting failed before Clippy, tests or release build could run. The global formatting gate is temporarily removed so compile/lint/test gates can provide signal; restore formatting enforcement after a dedicated formatter-only cleanup. This is not a claim that the Rust test suite passed.
- Next: attach spatial samples to match simulation output and persist/query them without breaking existing match-event consumers; then run Clippy, tests and release build on the exact resulting commit.


**Spatial events wired into match simulation — 2026-11-20 (PR #447):**
- Each simulated minute deterministically repositions active players using role lanes, player pace and team direction; each movement is emitted as a spatial event with normalized start/end coordinates.
- Every third minute, the engine resolves a possession pass to the nearest teammate. Opponent positions are checked against the pass corridor; an intersecting defender produces a tackle/interception spatial event instead.
- The engine aggregates per-player 10×10 heatmaps from the same movement samples. The existing match result event stream remains backward-compatible; spatial events and heatmaps are separate result fields.
- Calendar fixture processing persists the spatial timeline and heatmaps in owner-scoped fd.match_spatial_events and fd.match_player_heatmaps. The fixture API now returns both collections alongside conventional match events.
- Added service/Supabase migration 0012 and exact parity CI check. No production migration has been applied.
- **Validation pending:** latest code has not yet passed Clippy, Rust tests, PostgreSQL migration/RLS tests or release build. Spatial possession is currently a deterministic first-pass model (nearest receiver + corridor interception), not a calibrated ball-physics or full 22-player tactical solver. Do not claim match realism or production readiness.


## Living World / реакция мира на действия игрока — 2026-11-21

- Added `docs/football-dynasty/LIVING_WORLD.md` as the implementation contract for a persistent event → player awareness → response/action → knowledge-gated NPC/world reaction → delayed consequence loop.
- Defines deterministic tick/event generation, channels for player awareness, action validation and outcomes, actor knowledge/motives, causal fact records, bounded reaction queues and cascade safeguards.
- Acceptance vertical slice: location-based incident reaches the player via a plausible channel; player may act or ignore; witnesses/media/authorities respond only when informed; a second-order reaction changes future world state; state survives reload and commands are idempotent.
- Phased LW0–LW7 tasks are recorded (contracts/data model, tick, awareness, player action, NPC response, causal graph, UI integration, validation).
- **Status: specification committed only.** No living-world runtime, database migration, event UI, or second-order NPC reaction is implemented yet. The existing calendar/event system is not yet evidence of this behavior. Next development increment should implement LW0 and a narrow LW1–LW5 vertical slice, then test persistence and causal chain before widening content.


### LW0 / living-world engine first slice — 2026-11-21 (implementation in progress)

- Added Rust pure-core types for incidents, player responses, immediate reactions, world facts, and delayed consequence records in `living_world.rs`; deterministically resolves help/report/ignore, knowledge-gated witness reaction, and delayed follow-up. Unit tests cover witnesses, no-witness suppression, reporting, ignoring, delayed due-day behavior and deterministic replay.
- Added mirrored PostgreSQL migration 0013 for persistent world events, causal facts, and delayed reaction queue, with campaign-scoped constraints, uniqueness/idempotency keys, due indexes and RLS owner policies.
- Added CI migration-parity check for 0013.
- **Not yet runtime-integrated:** these are core contracts, migration, and pure tests; there is no API to create/respond/inspect world incidents, no persisted reaction execution, and no UI. LW0 database schema and pure logic exist, but vertical slice is not complete until API transactions, ticking, persistence tests and UI are wired.
- Current validation: new rust-engine CI was triggered on commit `29725db` and is queued. The older football-dynasty-rust workflow at commit `29725db` failed with an empty jobs response; that failure is not actionable yet and must be re-run/checked. No green result is claimed.


### Living world runtime integration — 2026-11-21

- Integrated `tick_living_world` into every in-game day advanced by `advance_time`. A deterministic date-keyed club-district incident is created once per campaign/date; due reactions are consumed in the same campaign transaction.
- Added authenticated campaign endpoints: `GET /api/v1/campaigns/{campaign_id}/world/events` and `POST /api/v1/campaigns/{campaign_id}/world/events/{event_id}/respond`.
- Player responses `help`, `report`, and `ignore` now write causal facts, resolve the incident, persist knowledge for witnesses or local authorities, and schedule idempotent delayed reactions. On a later time tick, those reactions create child world events linked to the source event and record a processed fact.
- Added `fd.world_actor_knowledge` to both migration copies; actor knowledge is campaign-scoped, unique per actor/event, RLS-protected, and used to gate the reaction chain.
- CI now applies every SQL migration in order to a fresh PostgreSQL 16 database before parity checks, Clippy, tests and release build. The full migration chain completed successfully on run `44906142770`; Clippy/tests/release build were still running at the time of this update.
- The legacy `generated_events` counter remains scoped to the calendar inbox; living-world incidents and delayed reactions are exposed through the separate world-events feed and do not change that existing API contract.
- **Scope/remaining:** first deterministic incident vertical slice is wired into time advancement and API; actor motives, schedules, richer NPC action selection, and frontend presentation remain to be implemented. An authenticated API integration test now exercises the player response and delayed causal follow-up; its CI result is pending. No production database migration or deploy has been performed.

**Living-world domain/runtime/UI integration — 2026-11-21 (PR #447):**
- The authenticated response handler now delegates action resolution to the pure living_world::resolve_incident domain rules instead of maintaining a second set of response rules in SQL-facing code.
- Persisted world facts, immediate reactions, delayed reaction queue entries and actor knowledge are derived from the same domain result. The three response paths (help/report/ignore), witness-gated consequences and due-day rules remain deterministic.
- The Football Dynasty screen now loads the campaign-scoped world-event feed and exposes help/report/ignore actions for incidents; delayed news, witness and investigation events appear in the same feed with causal parent links.
- The PostgreSQL-backed campaign lifecycle test asserts witness count, immediate reactions, queued follow-up type, delayed child-event parentage and exact idempotent replay of a repeated response.
- The Rust engine workflow applies the full PostgreSQL migration chain, checks migration parity, runs Clippy with warnings denied, all Rust targets and the release build. The TypeScript/React changes are covered by the repository CI workflow.
- Validation for this latest increment is pending on the exact final commit; do not mark the UI/domain slice accepted until both the Rust engine workflow and general CI finish successfully.

**Additional simulation correctness fixes — 2026-11-21:**
- Delayed living-world reactions now verify the source event has persisted knowledge for the relevant actor before materializing a child event. Local-news follow-up requires the media knowledge record, witness reports require an informed witness, and investigation updates require local-authority knowledge; uninformed queued reactions are cancelled.
- Player clean-sheet credit is now calculated from each player's actual on-pitch interval, including substitution minute and event sequence ordering. A player must complete at least 60 minutes without conceding while on the pitch; final team score alone is no longer used as a proxy.
- These changes are covered by the existing PostgreSQL-backed help → news follow-up integration path and the match lifecycle/statistics tests. Exact-head CI is pending.

**Exact-head acceptance results — 2026-11-21, PR #447, commit b104b375037e9c86f5569c92bd644319a9c44d3c:**
- `rust-engine` run 44926396810 completed successfully: complete PostgreSQL migration chain, service/Supabase migration parity for match engine, spatial events and living world, Clippy with warnings denied, all Rust targets/API integration tests, and release build.
- General `ci` run 44926396845 completed successfully: frontend unit/property/data-integrity tests and coverage gate, nine-locale translation check, TypeScript typecheck and production build, Edge Function checks/tests, Python tests and Qwen agent policy tests.
- The separate legacy workflow `.github/workflows/football-dynasty-rust.yml` still emits a push-triggered failed run with zero jobs and no job logs. The PR's dedicated Rust workflow and general CI both pass on the exact head; do not treat the empty legacy run as evidence that Rust tests failed.
- PR #447 remains open and draft. No merge, production database migration or deployment has been performed.

## 9. Football Dynasty — user-visible completion contract (2026-11-21)

**This section supersedes any earlier wording that could imply the full management game is already implemented.** The currently visible screen is still a limited vertical slice (club, matches, events, dynasty). Rust domain modules, SQL tables, migrations, API handlers, CI and a successful deployment are not proof that a feature is playable.

### Required playable systems

| ID | Player-facing system | Required working journey | Evidence required before VERIFIED |
|---|---|---|---|
| FD-UI-01 | Squad management | Open club squad, inspect persisted players/positions/attributes, choose formation and starting XI/bench, save and reload | UI browser test + owner-scoped API integration + PostgreSQL persistence/reload |
| FD-UI-02 | Training and development | Assign team/individual training, advance game time, see attribute progression, fatigue/recovery and potential limits | Command/API/UI E2E + deterministic domain tests + persisted before/after values |
| FD-UI-03 | Matchday and tactics | Select lineup/tactics; advance to fixture; see player-driven match events, scorers/assists/substitutions and updated stats/table | Real campaign integration test + persisted event/stat reconciliation + UI E2E |
| FD-UI-04 | Player availability and career | Injuries, dated recovery, suspensions, appearances, contracts and expiry affect selection and match completion | Calendar integration tests + persisted lifecycle transitions + UI journey |
| FD-UI-05 | Transfers and contracts | Browse targets, negotiate/confirm transfer, update both squads, budget and contract history atomically | Transaction tests, ledger/squad reconciliation, authorization and UI E2E |
| FD-UI-06 | Club operations | View cash flow, wages, budgets and facilities; make a decision with a persistent effect | Double-entry reconciliation + command/API/UI E2E |
| FD-UI-07 | Living football world | Rival clubs use squads and play fixtures; league tables, player development and season transitions progress consistently | Multi-club season simulation + deterministic/replay tests + UI-visible results |

### Integration order

1. Complete squad read/write and lineup selection end-to-end.
2. Connect the career lifecycle processor to the persisted calendar/advance_time transaction: training, recovery, availability, match appearances, suspensions and contract dates.
3. Connect real squad/tactics inputs to the match engine and persist/reconcile match output.
4. Add transfer and club-finance commands with atomic ledger and roster changes.
5. Add rival-club decision loops, full season progression and rollover.
6. Expose each completed capability in the game UI; add browser journeys and reload checks.

### Hard acceptance rules

- A module with unit tests but no production call path is **NOT IMPLEMENTED** for the player.
- An API route without a reachable screen and successful user journey is **NOT PLAYABLE**.
- A screen backed by mock/static data is **NOT IMPLEMENTED**.
- A successful commit, CI run, migration, build or deployment proves only that specific layer; it never proves gameplay.
- Each row above remains **NOT VERIFIED** until the evidence listed in its last column exists on the same immutable candidate SHA and the deployed build is confirmed to contain that SHA.
- Do not mark the overall Football Dynasty milestone complete while any required system above is absent from the actual game.
- Record exact commit, CI run, deployment ID/URL, browser test and persistence evidence beside each state change. If evidence is absent, write **NOT VERIFIED** and continue implementation.

### Current baseline (verified by source inspection, 2026-11-21)

- src/screens/FootballDynastyScreen.tsx exposes only the Club, Matches, Events and Dynasty tabs.
- The screen's client workflow does not yet expose player squad management, training commands, transfer negotiation or club finance operations.
- services/football-dynasty/src/player_lifecycle.rs contains pure lifecycle rules, but these are not yet wired into persisted campaign match completion / a player-facing training workflow.
- services/football-dynasty/src/api.rs exposes campaign creation/read, heir/succession and the removed legacy advance route; the separate simulation API handles events/calendar simulation. There is no complete player-facing management API surface for the systems in FD-UI-01..07.
- The production deployment for bb4887be2a37e556dc4bd91a042d838c5fc95bcd reached Vercel state READY. This confirms deployment state only; no complete management-game journey was verified by that fact.

**Overall status: IN PROGRESS — limited vertical slice, not the requested full football management game.**


## Football Dynasty — matchday board decisions (2026-11-25)

- Implemented on a dedicated mainline Draft PR branch: every fixture involving the campaign's `is_player_controlled` team creates one pending, fixture-keyed `match_board_review` event in the same calendar transaction.
- Outcome-specific decisions are win/draw/loss and venue-aware; choices persist club reputation or dynasty prestige changes. Loss choices include a bounded `GREATEST(0, reputation-1)` effect.
- The existing Events inbox renders the persisted title/body/choice labels and submits through the existing idempotent event-resolution API; no UI fork or schema migration is needed.
- Regression coverage: pure tests cover all three result paths and home/away wording; PostgreSQL lifecycle test verifies event generation, actual effect, replay idempotency, and the reputation floor. Calendar generated-event and expiry expectations account for reviews.
- This is a smaller verified-gameplay slice ported from the stale #446 work onto current main; matchday ticket-revenue accounting and standings position/goal-difference changes from #446 were intentionally not included.
- Initial exact-head CI run [#1788 / 45606031925](https://github.com/Aloews/sherlock-scholes-/actions/runs/45606031925) compiled the feature, passed Clippy and 46 unit tests, but failed the PostgreSQL lifecycle assertion: month expiry count was 8, while the old expectation remained 5. Corrected the expected count to 8; rerun is required.
- Draft PR synchronize did not expose a CI run on the updated exact head; added a narrow push trigger for this feature branch to run the same full Rust checks, not a bypass. The latest push run must still be inspected.
- Next priority remains FD-UI-01 squad inspection and editable lineup persistence; this slice does not complete that contract.

- Implemented on a dedicated mainline Draft PR branch: every fixture involving the campaign's `is_player_controlled` team creates one pending, fixture-keyed `match_board_review` event in the same calendar transaction.
- Outcome-specific decisions are win/draw/loss and venue-aware; choices persist club reputation or dynasty prestige changes. Loss choices include a bounded `GREATEST(0, reputation-1)` effect.
- The existing Events inbox renders the persisted title/body/choice labels and submits through the existing idempotent event-resolution API; no UI fork or schema migration is needed.
- Regression coverage: pure tests cover all three result paths and home/away wording; PostgreSQL lifecycle test verifies event generation, actual effect, replay idempotency, and the reputation floor. Calendar generated-event expectations account for reviews.
- This is a smaller verified-gameplay slice ported from the stale #446 work onto current main; matchday ticket-revenue accounting and standings position/goal-difference changes from #446 were intentionally not included.
- CI is required on the exact PR head before marking VERIFIED. Next priority remains FD-UI-01 squad inspection and editable lineup persistence; the board-decision slice does not complete that contract.


## FD-UI-01 squad inspection — Draft PR #451 (2026-11-27)

- Verified prior slice PR #450 exact head 11ce9f8ad523856795a9efaa874f53e21c182ffe: Rust engine run #160 / 45606581898 SUCCESS; full CI run #2996 / 45606581624 SUCCESS; ten regression workflows SUCCESS. Vercel check SUCCESS for that exact SHA (deployment check target: https://vercel.com/aloews-projects/sherlock-scholes/2cwARtVrVmvDDYmp3vm4C1gW7xFq). PR #450 is still Draft and mergeable; no merge performed.
- PR #451 branch feat/dynasty-squad-inspection-20261127 adds an owner-scoped GET /api/v1/campaigns/{campaign_id}/squad read API using existing fd.teams/fd.players/fd.team_tactics tables, no migration.
- Frontend adds a fifth Squad tab, lazy loading, retry/error/empty states, and a compact 19-player view with shirt number, position, age, potential, six attributes, availability dates, wage, market value and contract end.
- Tests added: frontend API response shape/route test and PostgreSQL lifecycle test for 19 seeded players, default formation, sorted shirt number, goalkeeper/attributes and cross-owner 404 isolation.
- Status: IMPLEMENTED IN DRAFT BRANCH; exact-head CI and Preview pending. FD-UI-01 remains incomplete: lineup/bench selection, save/reload persistence and browser end-to-end acceptance are not implemented or verified.
- Next: persist the selected starting XI/bench and formation in an owner-scoped API transaction, then test save/reload and matchday consumption of that lineup.

### Verification update — PR #451 prior exact head 71d8e4d59e96d91552d609f3a288df4779a14ae5

- Rust engine run #161 / 45991958238 SUCCESS; Rust format, Clippy, migration smoke, API/engine tests and release compile all completed.
- Main CI #2997 / 45991958521 SUCCESS; Python, frontend unit/property/data-integrity and coverage, translations, edge functions, typecheck and build completed. Mutation and voice checks were skipped by their workflow conditions.
- The regression workflows for the exact prior head also completed successfully.
- Vercel check is SUCCESS, but the corresponding deployment is CANCELED with an ignored-build-step reason. This is not a ready Preview and no preview URL is confirmed. Project ignore-build configuration was not changed.
- Code is verified on the prior head; this MAP-only commit requires exact-head checks again. Squad UI has no browser E2E yet.

## Football Dynasty — persisted matchday lineup (FD-UI-01 follow-up)

- The squad screen exposes starter and substitute selection for the next scheduled fixture.
- The owner-scoped lineup mutation validates the controlled club, fixture state, roster membership, duplicate IDs, player availability, 11 starters and formation-position counts.
- The save is transactional and serializes concurrent edits by locking the target fixture and controlled team rows.
- Fixture-specific formation is persisted on `fd.match_lineups`; the match loader reads that formation for the exact fixture, so changing one fixture does not invalidate later fixtures.
- Service migration `0014_fixture_lineup_formation.sql` is mirrored by the Supabase migration and checked by the Rust CI workflow.
- Integration coverage verifies persistence, reload of the exact selected XI and bench, fixture-specific formation precedence in match simulation, invalid formation rejection and cross-owner 404 isolation. Browser E2E and deployed Preview verification remain separate acceptance gates.


### FD-UI-01 resilience follow-up — 2026-11-27

- Saved lineup restoration now revalidates every persisted starter and substitute against current injury/suspension eligibility, duplicate IDs, and formation-position counts. Invalid/stale selections are rebuilt from currently eligible squad members rather than restored into an unsavable state.
- Match simulation now promotes an eligible same-position substitute when a previously saved starter becomes injured or suspended before kickoff. If the bench cannot restore the required formation, the engine still fails explicitly rather than silently simulating an invalid XI.
- Added frontend regression cases for exact saved-lineup restoration, late unavailability and malformed/duplicate persisted IDs. Added PostgreSQL lifecycle coverage for a late injury and same-position bench promotion; exact-head CI is running and this increment is not VERIFIED until it passes.


## FD-UI-02 — Training, development and recovery (implementation in progress, 2026-11-27)

- Added service migration `0015_player_training_development.sql` and an identical Supabase mirror `20261127140000_football_dynasty_player_training_development.sql`. The Rust workflow compares the two files and applies the complete migration chain to an ephemeral PostgreSQL 16 service.
- Added owner-scoped, idempotent `POST /api/v1/campaigns/{campaign_id}/training`. It accepts a player subset for individual plans or the complete controlled squad for team plans; duplicate, foreign-campaign, invalid-focus and invalid-intensity requests are rejected. Goalkeeping focus is restricted to goalkeepers.
- Persisted plans in `fd.player_training_plans`; daily results are written to `fd.player_training_log` with before/after attributes, gain, fatigue and morale deltas. Both tables use campaign-owner RLS and composite campaign/player foreign keys.
- The existing calendar transaction now applies the pure Rust lifecycle rules each in-game day: deterministic training growth capped by potential, intensity-dependent fatigue, morale effects, and explicit recovery. The daily log and player updates share the calendar transaction.
- The Squad UI exposes team/individual target, training focus, intensity and recovery; player cards display the persisted plan plus stamina, fatigue and morale. The existing Dynasty calendar controls advance the game clock; returning to Squad reloads persisted player state.
- Balanced development excludes the goalkeeper-only attribute; specialist goalkeeper sessions cannot be assigned to outfield players. Recovery uses a separate zero-intensity plan and provides additional daily fatigue reduction.
- PostgreSQL lifecycle coverage assigns and replays a training plan, checks owner isolation and invalid focus, advances the calendar, verifies real attribute changes and potential caps, reads the saved plan through the squad API, then applies recovery and verifies daily recovery logs and persisted fatigue.
- FD-UI-02 remains **NOT VERIFIED** until exact-head Rust/PostgreSQL and frontend CI pass, and a browser journey is run. Vercel is not required for migration, API, database or local-build validation; deployed Preview acceptance is a separate later gate.

### FD-UI-01 matchday recovery hardening

- Late-injury promotion now updates the persisted `fd.match_lineups.role` values before player match statistics are derived. This keeps the in-memory XI, match simulation and PostgreSQL minutes/started flags consistent. The previous exact-head Rust integration run exposed the mismatch; this fix is included in the current branch and must pass fresh CI.


### Exact CI evidence — 2026-11-27

- Rust engine run `46023396150` passed on code SHA `9dc39fc4cfbd5539ff25756b6aa80a8cddbefdec`: PostgreSQL 16 applied the complete service migration chain; migration parity through `0015_player_training_development.sql` passed; Clippy with warnings denied passed; all Rust unit/API/PostgreSQL lifecycle tests passed; release binary compiled.
- General CI run `46024083299` passed on UI SHA `d9d8cc047b8fe99543de0dbc1f06902b4ea9165e`: TypeScript typecheck and production build, frontend unit/property/data-integrity tests and coverage gate, nine-locale translation check, Edge Function checks, Python tests, Qwen agent-policy tests and mutation testing passed. Voice check was skipped because no live voice endpoint was configured.
- The PostgreSQL lifecycle test verified a real persisted training attribute increase, the potential ceiling, an eight-point intensity-80 fatigue load, idempotent assignment replay, cross-owner rejection, daily recovery log entries and an additional eight-point recovery reduction. The matchday test also verifies persisted substitute promotion and the controlled team's XI statistics.
- The Squad screen now includes an in-place one-day calendar advance so the user can apply a plan and immediately inspect the refreshed PostgreSQL-backed player state.
- These are CI checks against an ephemeral PostgreSQL 16 instance, not writes to the production Supabase database. Migration `0015` is mirrored but has not been applied to production. No Vercel deployment or Preview is used for these checks.
- FD-UI-02 remains **NOT VERIFIED as a complete player journey** until browser E2E is run. PR #451 remains Draft; no merge or production action.


### Workflow consolidation — 2026-11-27

- Consolidated the previous duplicate/empty-job `.github/workflows/football-dynasty-rust.yml` into `.github/workflows/rust-engine.yml`. The active Rust workflow now includes Clippy, complete migration-chain smoke tests, byte-for-byte service/Supabase parity, PostgreSQL lifecycle tests, release build, and the separate owner-scoped RLS SQL suite (anon/authenticated roles included).
- The duplicate legacy workflow is removed from this PR branch to avoid a failed zero-job check; its owner-RLS coverage is preserved in the active workflow.
- Current branch head `c4a0aacef30b66ce4760d81481ab2cf6c1d07a65` is being rechecked after the final training-log and controlled-squad scoping changes. Earlier exact-head evidence above remains tied to its stated SHA and is not substituted for this run.

- Formatting is not currently a CI gate because the existing Rust codebase contains pre-existing rustfmt drift; this is intentionally not reported as a pass. Clippy, compilation, integration tests and release build remain enforced.


### FD-UI-02 database readiness — 2026-11-28

- Applied the additive FD migrations to the connected Supabase PostgreSQL 17.6 project in order: fixture-specific formation (0014 mirror), player training plans/log (0015 mirror), training-policy initplan (0016), and the pinned owner-context helper (0017).
- Live catalog verification: `fd.match_lineups.formation` exists with default `4-3-3`; `fd.player_training_plans` and `fd.player_training_log` exist, both have RLS enabled and one owner policy; both tables currently contain zero rows. No campaign/player data was seeded or modified by migration deployment.
- The training owner helper is SQL/STABLE, uses `search_path=pg_catalog`, is not SECURITY DEFINER, and EXECUTE is granted to `fd_runtime`; the two training policies use a scalar subquery to evaluate owner context once.
- Supabase security/performance advisor no longer reports the two training tables under `auth_rls_initplan`; the remaining training-related advisory entries are unused-index INFO notices because the new tables are empty. Existing unrelated project-wide advisor findings remain outside this slice.
- PostgreSQL lifecycle CI proves actual training-plan persistence, idempotent replay, owner isolation, attribute growth bounded by potential, daily audit logging, and recovery-driven fatigue reduction on an ephemeral PostgreSQL database. The live schema is prepared; application runtime/API deployment is not claimed.
- Additional API regression coverage rejects intensity above 100 and prevents goalkeeper-specialist training from being assigned to an outfield player. Exact-head CI for the follow-up commits is pending.


### Exact-head verification — PR #451 / 2026-11-28

- Candidate code SHA `830f1d87e119023f84175f84b4329df6fdfc2ef8` passed the active Rust engine workflow run [#238 / 46171659520](https://github.com/Aloews/sherlock-scholes-/actions/runs/46171659520): complete PostgreSQL migration-chain smoke, byte-for-byte migration parity through 0017, Clippy with warnings denied, Rust/API/PostgreSQL lifecycle tests, owner-scoped RLS SQL checks, and release compilation.
- The same candidate SHA passed general CI run [#3078 / 46171659653](https://github.com/Aloews/sherlock-scholes-/actions/runs/46171659653): frontend typecheck/build, frontend unit/property/data-integrity coverage, nine-locale translation check, Edge Function checks, Python tests and Qwen agent-policy tests. Mutation and voice jobs were skipped by workflow conditions.
- All ten PR-triggered regression workflows associated with this SHA completed successfully: player-stats SQL, room-code, RPL standings, deck/squad filter, smart-deck intent, room-code concurrency, dynamic-player discovery, accumulator settlement and transfer-refresh queue (the fetch returned ten total workflows including Rust and CI).
- This confirms CI for the exact code SHA above. It does **not** establish browser E2E, a ready Vercel Preview, or production API/UI deployment. The PR remains Draft and unmerged.
- Production Supabase schema readiness is a separate verified layer: migrations 0014–0017 were applied and catalog/RLS/helper properties were checked; the new training tables remain empty. No player/campaign rows were seeded by these migrations.
- FD-UI-01/02 are implemented and exact-head CI-verified in this branch, but remain **NOT VERIFIED as complete browser journeys** until browser E2E is run against a real API/database environment.

### Next implementation slice — FD-UI-03 Matchday and tactics

- Build on the persisted fixture-specific XI, bench and formation rather than introducing a second lineup model.
- Complete the manager journey from upcoming fixture through kickoff to a match report that reads persisted Rust-generated score/events/player statistics; do not calculate match outcomes in TypeScript or render mock events.
- Reconcile fixture score, match events, scorer/assist attribution, substitutions, player minutes/starts and competition standings in the same idempotent calendar/matchday lifecycle. If any relation is not yet persisted or updated, implement it with owner-scoped API access and transactional PostgreSQL writes.
- Add PostgreSQL lifecycle tests for replay/idempotency, score/event/stat reconciliation, controlled-team isolation and failure rollback; add frontend API/UI tests and a browser E2E journey.
- Keep this work on a Draft PR until exact-head CI, browser E2E and deployed runtime evidence all refer to the same immutable candidate SHA. Do not deploy on every commit; batch a reviewed release candidate.


## Football Dynasty vertical-slice completion gate — 2026-11-28

**Priority decision:** complete FD-UI-01 and FD-UI-02 end-to-end before starting FD-UI-03 or connecting any additional game systems. This section supersedes earlier roadmap language that suggests moving on to matchday/tactics as the next implementation milestone.

### Current evidence (do not overstate)

- The Rust lifecycle integration test exercises campaign creation/replay, a persisted fixture lineup, GET /squad reload of starter/substitute IDs, fixture-specific formation, training-plan persistence/replay, daily PostgreSQL player attribute/fatigue updates, training audit rows, recovery ticks, owner isolation, and played-fixture report reconciliation.
- The frontend exposes the squad editor and training controls and reloads the campaign aggregate from the API when a campaign is selected. The squad API is loaded when the Squad tab is opened; lineup and training mutations call the Rust API, not direct client SQL.
- Exact-head CI is green for documentation commit `5101c35e47ca51c6d2e53fb04049b4f6c2b89326`: Rust Engine run [46174796377](https://github.com/Aloews/sherlock-scholes-/actions/runs/46174796377) and main CI [46174796301](https://github.com/Aloews/sherlock-scholes-/actions/runs/46174796301) passed; associated regression workflows also passed.
- Production schema migrations 0014–0017 are applied and catalog/RLS verified. This is database-schema evidence, not proof that the deployed application runtime is serving these code changes.
- A real browser/Telegram Mini App E2E run has not yet been evidenced. A fresh-page reload is partially covered by API-level persistence assertions, but not yet by a browser test that exercises the rendered UI against the deployed Rust service and PostgreSQL.

### Required closure gates — FD-UI-01 + FD-UI-02

1. **Campaign restore:** from a fresh browser context, authenticate with Telegram initData, list campaigns, reopen an existing campaign, and reconstruct campaign date/status, squad, saved fixture XI/bench/formation, each player's training plan, attributes, fatigue, morale, fixtures, and events from PostgreSQL. No state may depend on React memory or local mock data.
2. **Lineup round-trip:** edit formation and XI/bench in the UI; save; verify the transaction's committed rows; navigate away/reload/new browser context; verify the same formation and IDs are rendered. Cover invalid formation, duplicate IDs, wrong team/player, unavailable players, concurrent saves and a failed write with no partial rows.
3. **Training round-trip:** assign team and individual plans through UI; verify plan rows and owner scope; reload in a fresh browser context; verify persisted focus/intensity for every targeted player. Cover recovery, goalkeeper-only focus, intensity bounds, injured players, repeated command, concurrent assignment and failed transaction rollback.
4. **Calendar transaction:** advance one or multiple days; verify date, training logs, player attributes, fatigue, morale, injury/suspension expiry and match completion are committed atomically. Replaying the same idempotency key must return the original result without duplicate daily logs, attribute growth, fixture events, player stats or calendar movement. A different key must not reapply already-processed game dates.
5. **Isolation/security:** cross-owner reads and writes return 404; verify runtime DB role and transaction-local owner context; assert no browser call accesses private `fd` schema directly.
6. **Failure/recovery:** force a constraint/DB failure mid-command and verify rollback leaves no partial plan, lineup, player update, audit row or date advance; retry with the same idempotency key and verify one committed outcome.
7. **Browser E2E:** run the complete user path against a real API service and PostgreSQL environment, not mocked fetch handlers: open campaign → Squad → change XI/formation → save → reload → verify restored selection → assign training → reload → verify plan → advance calendar → verify updated attributes/fatigue/logs.
8. **Release evidence:** exact-head Rust/PostgreSQL and frontend CI, browser E2E, migration parity and live runtime health must all identify the same immutable candidate SHA. Only then mark FD-UI-01/02 complete. Do not merge/deploy before these gates are met.

### Explicitly deferred

- FD-UI-03 Matchday/tactics presentation and any new football, economy, staff, rival or world subsystems are deferred until all eight closure gates above pass.
- Do not interpret existing match-engine integration assertions as acceptance of the full FD-UI-01/02 UI-to-database-to-reload journey.
- Do not use a successful schema migration, CI workflow, or API-level test as a substitute for real browser/runtime evidence.


## Local AI content pipeline — 2026-11-30

- **Scope:** football-digest enrichment, on-demand digest summary, Smart Deck card selection, and Smart Deck editorial copy now use local Ollama inference (`qwen2.5:3b`) through the GitHub Actions worker; no hosted LLM endpoint is used by these flows.
- **Architecture:** source collection and Telegram/card validation remain in Supabase Edge Functions. Model work is queued in the service-role-only `public.local_ai_jobs` table and processed by `.github/workflows/local-ai-content.yml` every five minutes (up to four jobs per run).
- **Player data integrity:** source-backed player discovery is unchanged. Qwen only selects IDs from a compact canonical catalog; the Edge Function reloads selected IDs from active `cards` and re-applies explicit category/position constraints before returning them.
- **Digest reliability:** `football-digest` only ingests RSS/ESPN/video sources. Migration `20261130183000_digest_schedule_independent_of_model.sql` removes the old hosted-model budget gate from the ingestion schedule.
- **Current evidence:** implementation is on draft PR for branch `feat/local-ai-digest-deck-20261130`; CI and runtime verification are pending. Scheduled worker execution starts only after merge to the default branch. The worker's production use also requires the two reviewed migrations and Edge Function deployment.
- **Not claimed:** no production migration, function deployment, Telegram smoke test, production write, or successful local-model job has been performed from this branch. See [LOCAL_AI_CONTENT_PIPELINE.md](./LOCAL_AI_CONTENT_PIPELINE.md) for the architecture and release gates.


## Local AI queue reliability and failed Smart Deck recovery — 2026-12-03

- Replaced the invalid zero-job local worker workflow with `.github/workflows/local-ai-queue-worker.yml`. The old `local-ai-content.yml` workflow was removed after confirming the runner context `runner.temp` was evaluated at job-level environment scope and caused workflow registration failure before jobs were scheduled.
- Production queue processing is now local-only Ollama/Qwen `qwen2.5:3b`, `OLLAMA_NO_CLOUD=1`, one job per run, 360-second model request timeout, one inference process at a time. Main pushes do not launch the production worker. Explicit `qwen-run/**` pushes, schedule and manual dispatch are the only queue/smoke triggers.
- Offline contract checks are independent of the production queue lock. The 100-card synthetic Qwen smoke has its own concurrency group and explicitly requires `selection_mode=local_qwen`; catalogue fallback is not accepted as real model-ranking success.
- Smart Deck 100-card failures were reproduced in production queue rows: two requests exhausted 3/3 attempts, one with local-model timeout and one with truncated JSON. Those rows remain `failed`; attempts were not reset and no duplicate job was created.
- Worker recovery on `main` now supports source-verified catalogue fallback for Qwen timeout/truncated JSON/incomplete large responses. It only returns exact IDs from the compact active-canonical catalogue and clearly marks `selection_mode=verified_catalog_fallback`; unexpected transport/HTTP errors remain failures. Unit tests cover the negative controls. The 100-card catalog no longer truncates at 64 candidates, uses 8K context and bounded output.
- The Smart Deck polling Edge Function was deployed to Supabase project `konoavrduynecxblqfvq` as `smart-deck-builder` version 20 (ACTIVE). `verify_jwt=false` was preserved because the function validates Telegram initData itself. A separate owner-scoped failed-job recovery path re-reads only active canonical cards from the saved job allowlist; it does not mutate failed job status or attempts.
- Deno regression run [47189654277](https://github.com/Aloews/sherlock-scholes-/actions/runs/47189654277) passed. Every recovery source/test blob in that run was verified equal to current main before deploying version 20.
- **Not yet verified:** a fresh authenticated Telegram poll of either of the two failed jobs (no initData credential available in the execution environment); a real Qwen 100-card smoke that completes with `selection_mode=local_qwen`; and a new queue-drain run writing a queued job result in production. Do not mark the 100-card model path or live recovery USER_JOURNEY_VERIFIED until these proofs exist.
- Specialized Postgres/Deno regression workflows now use path filters while retaining `workflow_dispatch`; the Smart Deck Deno path still runs intent, discovery and failed-job recovery tests. PR #475 (local Qwen trigger/smoke candidate) and PR #476 (regression workflow path filters) were superseded by equivalent main commits and closed.


## Football Dynasty release and production acceptance — 2026-12-04

### Mainline transaction-recovery hardening

- Superseded FD-UI-01/02 Draft work was not merged from its stale 57-commit branch. Its missing PostgreSQL transaction guarantees were selectively ported in PR #484 and merged to `main` as `4a8fba6daf458fd71e58c39dd9343f9fe522daa6`.
- PR #484 adds test-only coverage for lineup and training idempotency conflicts, injected late-write failures, full transaction rollback, retry after rollback, concurrent full-XI/bench saves, concurrent team training writes, calendar rollback, and recovery through a new Axum router plus a separate PostgreSQL pool.
- Exact PR-head SHA `f6ed657e05f2aead57121fd55605354bb903b847` passed Rust Engine run [#47354124295](https://github.com/Aloews/sherlock-scholes-/actions/runs/47354124295) and CI run [#47354124300](https://github.com/Aloews/sherlock-scholes-/actions/runs/47354124300). The merge commit has the identical Git tree SHA `a96b7869a571a84c43cab22e1bc0b20403f88cd4`.
- Exact `main` merge-commit CI is also green: Rust Engine [#47355350793](https://github.com/Aloews/sherlock-scholes-/actions/runs/47355350793) and full CI [#47355350782](https://github.com/Aloews/sherlock-scholes-/actions/runs/47355350782). The main CI run includes real Chromium → Rust API → disposable PostgreSQL → fresh browser context, mutation testing, frontend build/typecheck/tests, Python tests, Edge Functions, and Qwen policy tests. Voice check is skipped because no live voice endpoint is configured.
- The stale Draft PR #456 was closed without merging. Its lineup-slot replacement behavior is already in main through `toggleLineupPlayer` and frontend regression tests; its missing transaction tests were carried in #484. The remaining preview-only Telegram HMAC mode was intentionally not carried: production remains on the existing Vault-backed PostgreSQL verifier.

### Production deployment and live smoke

- Vercel Production deployment `dpl_6uTmyjnggqXGnEzMWQroeUq6c9cJ` is **READY** on `main` SHA `4a8fba6daf458fd71e58c39dd9343f9fe522daa6`; the production alias `https://sherlock-scholes.vercel.app` points to it. The prior deployment `dpl_9vxpuRM3jTbkm2gEFEZXL4XqhU5A` remains a rollback candidate.
- Direct live smoke on the production alias returned: homepage HTTP 200; `/health/live` HTTP 200; `/health/ready` HTTP 200 with `database=ok`; unauthenticated `/api/v1/campaigns` returned the expected HTTP 401 `telegram_auth_required`.
- Production and Preview settings are separated: `FD_DATABASE_URL` and `FD_AUTH_MODE=telegram_hmac` are Preview-only; `POSTGRES_URL` is Production-only. Production does not set `FD_AUTH_MODE`, so the Rust service uses its default `PostgresIdentityVerifier`. `FD_RUN_MIGRATIONS=false`; production migrations remain controlled, not boot-time mutations.

### Production database and verifier checks

- Supabase project `konoavrduynecxblqfvq` is `ACTIVE_HEALTHY`.
- Live catalog check: all 28 Football Dynasty tables have RLS enabled and 28 FD policies are present. Role `fd_runtime` exists. `public.tg_validate_init_data(text)` is SECURITY DEFINER with a pinned search path; EXECUTE is denied to `anon` and `authenticated` and granted to `fd_runtime`.
- A non-mutating verifier smoke was run inside PostgreSQL using the Vault secret without returning the bot token: under `SET LOCAL ROLE fd_runtime`, a synthetic valid Telegram signature was accepted, an expired signature was rejected, and a tampered hash was rejected. No application rows were written.
- Production Football Dynasty data snapshot at this audit: 2 campaigns, 24 scheduled fixtures, 0 played fixtures, 0 match events, 0 spatial events, 0 heatmap rows, 19 saved training plans, and 0 training-log rows. No campaign clock was advanced and no player/campaign records were seeded or modified.
- The browser acceptance proof for match telemetry remains isolated to disposable CI PostgreSQL: a played match produced 58 match events, 1,058 spatial events (998 movement, 58 passes, 2 tackles), 28 heatmap rows with 998 total samples, and persisted player stats. These are not production rows.

### Remaining exact acceptance boundary

- **Code, migration parity, browser journey, transaction rollback/concurrency tests, and production health/readiness are VERIFIED.**
- **Real Telegram Mini App authenticated campaign read/save/reload in production is NOT VERIFIED.** The production database signature verifier itself has been cryptographically smoke-tested as `fd_runtime`, and the HTTP middleware correctly rejects requests without initData, but no real user's Telegram `initData` was available to exercise an authenticated production session. Do not claim a complete production user journey until that path is tested.
- Production remains without a played match or stored spatial report. Do not fabricate match data or advance a user's campaign for a smoke test. A heatmap appears only after a real in-game match has been played and the persisted report is reloaded.
- FD-UI-03 remains deferred until the authenticated production campaign reload and real match-report journey are verified. Preserve the deterministic spatial-engine limitation recorded above; the current movement/receiver/interception layer is not yet a full ball-trajectory or dynamic-possession simulation.

## Production verification update — 2026-12-04 evening

### News digest and local model queue

- PR [#488](https://github.com/Aloews/sherlock-scholes-/pull/488) is merged. Migration `20261204190000_digest_news_requested_language_priority` is applied to production. Before the fix, the RPC ranked English and Russian stories in one global loudness order, allowing English to outrank localized stories. After the fix, live `digest_news('ru', 60, 24)` returns 60 Russian rows, 0 English rows in that 60-row window, and 0 leaked test fixtures. English remains a fallback when fewer localized stories are available.
- The language-order regression is permanently included in `.github/workflows/player-stats-sql-regression.yml`: an isolated disposable schema is created, the migration is applied, louder English fixtures are inserted, and the assertion verifies Russian ranks first. This SQL regression passed in CI and was also run inside a production `BEGIN … ROLLBACK` test before applying the migration.
- PR [#489](https://github.com/Aloews/sherlock-scholes-/pull/489) is merged. The local Qwen worker now claims up to eight jobs per invocation, serially (`OLLAMA_NUM_PARALLEL=1`), with a 30-minute workflow limit. Confirmed production worker runs #101 and #102 completed four and eight Qwen 2.5:3b jobs respectively; run #104 completed another eight with no unresolved failures. Latest queue snapshot: news summaries 29 completed / 5 queued; generated clip titles 19 queued; Smart Deck build 7 completed; Smart Deck editorial 5 completed. The old one-job-per-invocation bottleneck is removed; the remaining clip-title queue still needs consumption and the next scheduled main-branch worker run must be observed.
- Smart Deck has seven completed local-Qwen build jobs and five completed editorial jobs; the latest 20-card production request completed with `selection_mode=local_qwen` and 20 canonical card IDs. The 100-card Qwen smoke exposed a real model output limit: Qwen 2.5:3b hit the 2,400-token output cap when asked to return 100 UUIDs, then safely fell back to the verified catalogue. An index-based output path (short integer indexes mapped back to canonical IDs) is under isolated-branch testing; it is **not merged** and must not be described as verified until the real local-model smoke passes.

### Football Dynasty and production data boundary

- Latest read-only production snapshot remains: 2 campaigns, 24 season fixtures, 0 played fixtures, 0 match events, 0 spatial events, 0 heatmaps, and 19 player-training plans. The club-cache refresh and news/AI operations did not alter campaign state.
- Exact-main browser CI proves the campaign, lineup/formation, training, match-analysis, persisted telemetry/heatmap, and fresh-context reload path against disposable PostgreSQL. It does **not** prove a real user's authenticated Telegram Mini App read/save/reload on production; no live user `initData` was available. Do not mark the complete user acceptance journey finished without that session.

## Reliability recovery observation — 2026-12-07 08:27 UTC

**Repository and release state.** At the start of this observation, `main` was `98799b300fc8b6f40bb9564af89c67cd8c0184bd`. PR [#463](https://github.com/Aloews/sherlock-scholes-/pull/463) is already merged: head `b91366dfb086fc22aa5265579bd113b4da9cff27`, merge commit `861818352469ef36007061ef184ade0b77f76ab1`, recorded base `8f472ef761884d5c30872d78cee7ab2530ac771f`. Current PR metadata reports no inline review threads and no submitted reviews. The exact PR-head check inventory is 22 checks: 19 success and 3 skipped (`voice-check`, `player-photos`, `season-stats)); skipped remain NOT VERIFIED. The focused queue test job [46698550097](https://github.com/Aloews/sherlock-scholes-/actions/runs/46698550097) passed. The full PR CI job [46698549960](https://github.com/Aloews/sherlock-scholes-/actions/runs/46698549960) passed frontend, mutation, Python, build, Edge Functions and Qwen policy; voice remains skipped. There are no unresolved PR review threads.

**Current-main CI.** Exact SHA `98799b300fc8b6f40bb9564af89c67cd8c0184bd` has Rust Engine run [47498102871](https://github.com/Aloews/sherlock-scholes-/actions/runs/47498102871) successful, including complete migration parity, Clippy, engine/API tests and RLS verification. Main CI run [47498102758](https://github.com/Aloews/sherlock-scholes-/actions/runs/47498102758) has seven successful jobs (including real Chromium → Rust API → disposable PostgreSQL → fresh-context browser acceptance, mutation, frontend, build, Python, Edge Functions and Qwen policy) and one skipped job (`voice-check`). This is CI/disposable-PostgreSQL evidence, not authenticated production Telegram evidence.

**Production profile queue — read-only snapshot at 2026-12-07 08:26:50.612968 UTC.** Project `konoavrduynecxblqfvq`, table `public.profile_backfill_jobs`: 26,207 total; 7,730 pending; 0 running; 15,159 succeeded; 3,313 `no_data`; 5 failed. All 7,730 pending rows have remaining retry budget; 0 pending rows are exhausted and 0 have `attempts=0/max_attempts=0`. Pending rows are all `photo_tm`; oldest pending update is 2026-10-22 06:51:53.921138 UTC and newest is 2026-12-05 13:50:05.649745 UTC. The queue is claimable but still materially backlogged. Compared with the Dec 4 08:38 UTC snapshot (7,982 pending / 14,274 succeeded), pending decreased by 252 and succeeded increased by 885; this is aggregate net movement, not a claim that every refreshed record is net-new.

**Latest scheduled queue attempt.** Main workflow run [47779566384](https://github.com/Aloews/sherlock-scholes-/actions/runs/47779566384), run 217, failed after claiming one job. Its worker regression tests passed (41 tests). The worker correctly skipped the enqueue RPC because claimable pending work already exists. The single claimed row was job `id=4`, `photo_tm`, card `6e3b97b5-1e29-4e39-bdb6-310d7d87945f`. Transfermarkt regional endpoints returned HTTP 202 with zero-byte CloudFront responses; SoccerWiki had no identity-verified match. Read-after-write at 08:27:36 UTC confirms `cards.photo_url IS NULL`; job is now `failed`, attempts 6/6, with the upstream diagnostic preserved. The worker's terminal-failure exit is expected for an exhausted retry, not a CI test defect. Do not reset this row or bulk-reset failed/no_data work. The workflow currently schedules automatic runs with max_jobs=120/enqueue_limit=100; manual inputs can request max_jobs=10, enqueue_limit=1 and the command uses batch size 1. This run environment exposes GitHub Actions read/check/log operations but no workflow-dispatch operation, so the requested one-off 10-job manual production batch was not triggered. No production write was initiated in this observation.

**Club cache rebuild — production cron recovery now observed.** The previous 7/7 failure streak has ended: cron job 15 `rebuild-football-clubs` succeeded on Dec 5 (run 205517, 81.68s), Dec 6 (run 208302, 79.96s) and Dec 7 (run 211088, 78.47s). The Dec 7 execution began 06:25:00.031731 UTC and ended 06:26:18.505866 UTC; no timeout increase was made. Read-only table snapshot at 08:27:11 UTC: `club_match` 61,195 rows and `club_squad` 32,989 rows; both newest `fetched_at` values advanced to 2026-12-07 06:25:00.032038 UTC. The current `rebuild_club_matches()` definition still has its 30s local statement timeout, while the scheduled wrapper completed in 78.47s. The current read-only EXPLAIN uses `player_match_stats_club_refresh_idx` for an index-only scan, followed by incremental sort and Unique; estimated scan is 297,464 rows (cost 19,337.35), incremental sort cost 28,391.84, Unique cost 31,366.48. This confirms the existing incremental/unchanged-row and alias optimizations are now delivering scheduled production freshness. Do not start another migration solely to increase timeout. Continue monitoring for regression rather than treating the historical 7/7 streak as current.

**Remaining release boundary / next smallest blocker.** The queue still needs one explicitly bounded production worker batch (10 jobs, batch size 1, enqueue limit 1) and read-after-write verification for claimed IDs, source provenance, statuses, retry errors, pending count and oldest pending age. This is blocked by the absence of an Actions workflow-dispatch operation in the connected GitHub tool surface; do not substitute a 120-job scheduled run or direct database writes. Keep the queue backlog separate from the recovered club cron. Preserve separate evidence classes: CI, disposable PostgreSQL, Preview, production runtime, authenticated Telegram and persistent production state.

## Reliability recovery observation — 2026-12-08 08:38 UTC

**Exact repository state.** Main: `0795d5c2d85f6e0fececc077f96447235152104b`. PR [#463](https://github.com/Aloews/sherlock-scholes-/pull/463) merged; head `b91366dfb086fc22aa5265579bd113b4da9cff27`, base at merge `8f472ef761884d5c30872d78cee7ab2530ac771f`, merge commit `861818352469ef36007061ef184ade0b77f76ab1`. No inline review threads; no submitted reviews. Exact PR-head checks: 22 total, 19 success, 3 skipped (`voice-check`, `player-photos`, `season-stats`) — skipped are NOT VERIFIED. Twelve PR workflow runs inspected; all concluded success, including queue tests [46698550097](https://github.com/Aloews/sherlock-scholes-/actions/runs/46698550097) and full CI [46698549960](https://github.com/Aloews/sherlock-scholes-/actions/runs/46698549960). Both current-main push runs succeeded: Rust [47780614309](https://github.com/Aloews/sherlock-scholes-/actions/runs/47780614309), CI [47780614232](https://github.com/Aloews/sherlock-scholes-/actions/runs/47780614232). Main CI includes Chromium → Rust API → disposable PostgreSQL → fresh-context journey and mutation. Voice remains skipped. These are CI/disposable DB gates only.

**Production queue — read-only at 2026-12-08 08:38:16 UTC.** Project `konoavrduynecxblqfvq`: 26,207 total; 7,730 pending; 0 running; 15,159 succeeded; 3,313 no_data; 5 failed. Pending claimable 7,730; exhausted pending 0; pending attempts=0/max_attempts=0 0. Oldest pending updated_at 2026-10-22 06:51:53.921138 UTC. Schema confirms bigint id, text status, non-null integer attempts/max_attempts (default 3), timestamptz updated_at; claim/retry indexes present. Counts unchanged from Dec 7. No writes. Workflow source has manual workflow_dispatch inputs enqueue_only/max_jobs/enqueue_limit; scheduled/workflow_run paths force 120 jobs and enqueue limit 100. No workflow-dispatch action is exposed by connected GitHub tools. Thus the requested enqueue_only=false, max_jobs=10, enqueue_limit=1 run was not initiated. No direct SQL or 120-job substitute was used. Claimed IDs, provenance, read-after-write, retries and queue movement remain NOT VERIFIED.

**Club rebuild — corrected latest scheduled observation.** Cron job 15 remains active at 25 6 * * *. Dec 5 (runid 205517), Dec 6 (208302), Dec 7 (211088) succeeded in 81.68s, 79.96s and 78.47s. Dec 8 invocation (runid 213873) is marked failed with `server restarted` and no end_time; this is a restart interruption, not a statement-timeout diagnosis. Earlier Dec 2/4 failures timed out in match UPSERT; Dec 3 timed out in squad UPSERT. Live `rebuild_club_matches()` retains local statement_timeout=30s. `rebuild_clubs_all()` serially runs normalization, merge, squad, matches, prune, crests and name resolution. The match refresh index `player_match_stats_club_refresh_idx` covers (match_date,tournament,home_team,away_team,fetched_at DESC) and scores for valid undisputed rows. club_match has home/away/date and unique indexes; club_squad has card/current/unique-current indexes. Dec 7 full rebuild query duration logged as 84,560.638 ms. Dec 8 read-only table snapshot at 08:38:18.996 UTC: club_match 61,426 rows, freshest fetched_at 2026-12-08 06:25:00.092061 UTC; club_squad 32,998 rows, same freshness. Production freshness advanced, but Dec 8 cron is not a clean success. No migration or timeout change.

**Next action.** The one-off 10-job backfill dispatch remains the smallest blocker. For the club rebuild, implement bounded/keyset match and squad stages with restart/partial-stage/source-precedence regressions in isolated PostgreSQL before any reviewed migration; no code was changed because isolated-stage evidence was not produced this run. FD-UI-01/02 remains frozen; no Vercel deployment attempted. Keep CI, disposable PostgreSQL, Preview, production runtime, authenticated Telegram and durable production persistence separate.

**Sources:** [PR #463](https://github.com/Aloews/sherlock-scholes-/pull/463), [exact PR checks](https://github.com/Aloews/sherlock-scholes-/commit/b91366dfb086fc22aa5265579bd113b4da9cff27/checks), [main Rust](https://github.com/Aloews/sherlock-scholes-/actions/runs/47780614309), [main CI](https://github.com/Aloews/sherlock-scholes-/actions/runs/47780614232), [queue workflow](https://github.com/Aloews/sherlock-scholes-/blob/main/.github/workflows/profile-backfill-queue.yml), [Supabase cron/logs](https://supabase.com/dashboard/project/konoavrduynecxblqfvq/logs/postgres-logs).

## Reliability recovery observation — 2026-12-09 08:11 UTC

**Repository and PR state.** Live main ref is 177197b82630e82ccd5b08da94e5eabd80c5d157 (parent 69e861e7880c81464a40433f63315f243c4dadf3). PR [#463](https://github.com/Aloews/sherlock-scholes-/pull/463) remains merged: head b91366dfb086fc22aa5265579bd113b4da9cff27, base-at-merge 8f472ef761884d5c30872d78cee7ab2530ac771f, merge commit 861818352469ef36007061ef184ade0b77f76ab1. No inline review threads; merged PR discussion contains only the Vercel bot deployment comment. Exact PR-head check-runs: 22 total, 19 success, 3 skipped (NOT VERIFIED); no failures. Twelve PR workflow runs returned success, including [queue regression 46698550097](https://github.com/Aloews/sherlock-scholes-/actions/runs/46698550097) and [CI 46698549960](https://github.com/Aloews/sherlock-scholes-/actions/runs/46698549960).

**Current main check inventory.** GitHub check-runs API with per_page=100 returned all 86 check runs associated with the exact main SHA: 71 success, 6 skipped, 9 failure. This is an accumulated check-run inventory, not 86 required gates in a single release workflow. The two main push workflow runs [CI 48021647516](https://github.com/Aloews/sherlock-scholes-/actions/runs/48021647516) and [Rust Engine 48021647610](https://github.com/Aloews/sherlock-scholes-/actions/runs/48021647610) completed successfully. Skips include voice-check and conditional deck/season-stats/refresh jobs; skipped is NOT VERIFIED. Failure logs were inspected: the Dec 9 award-candidate refresh failed on Supabase REST HTTP 500 for player_season_stat season lookup; its watch failed because refresh failed. Other accumulated failures were unrelated to the backfill/club rebuild gate: enrichment/fame watcher, odds collection locked by its daily API-budget guard, ESPN collection, a non-production/invalid DAYS backup validation, and backup missing SUPABASE_STORAGE_S3_ENDPOINT. These are not treated as passing; no broad fix or unrelated feature change was made. The Dec 9 Supabase 500 is one observed upstream failure, not enough evidence for a code change.

**Production queue — read-only at 2026-12-09 08:11:06 UTC.** Project konoavrduynecxblqfvq: 26,207 rows; 7,730 pending; 0 running; 15,159 succeeded; 3,313 no_data; 5 failed. Of pending, 7,730 have remaining retry budget, 0 are exhausted, and 0 have attempts=0/max_attempts=0. Oldest pending updated_at is 2026-10-22 06:51:53.921138 UTC. The live profile_backfill_jobs schema has bigint id, uuid card_id, text task_type/status, non-null integer attempts/max_attempts (default 0/3), and timestamptz updated_at; it matches the worker's relevant columns and predicates. No writes. Workflow [profile-backfill-queue.yml](https://github.com/Aloews/sherlock-scholes-/blob/177197b82630e82ccd5b08da94e5eabd80c5d157/.github/workflows/profile-backfill-queue.yml) exposes manual inputs but sets scheduled/workflow_run/push execution to 120 jobs and enqueue limit 100. Connected GitHub action surface has no workflow-dispatch operation. Therefore no safe one-off enqueue_only=false, max_jobs=10, enqueue_limit=1 dispatch was possible; no scheduled 120-job substitute and no direct SQL mutation. Claimed IDs, source provenance, per-row read-after-write, post-run retry errors, and queue movement remain NOT VERIFIED.

**Club rebuild — production state corrected at 2026-12-09 08:11:35 UTC.** Cron job 15 last ran Dec 8 06:25:00.091985 UTC (runid 213873), status failed with server restarted and no end_time. Dec 5–7 runs (205517, 208302, 211088) succeeded; Dec 4 match UPSERT and Dec 3 squad UPSERT failures were actual 30s statement timeouts. No Dec 9 job-15 run existed in the latest six-run history. Current production definitions still have rebuild_club_matches() with local statement_timeout=30s; rebuild_club_squads() materializes full player-match-day and evidence temp tables; rebuild_clubs_all() serially runs normalization, merge, squad, matches, prune, crest, and resolved-name stages. Index inspection confirms player_match_stats_club_refresh_idx (match_date, tournament, home_team, away_team, fetched_at DESC INCLUDE scores, partial on valid undisputed rows), club_match home/away/date unique indexes, and club_squad card/current/unique-current indexes. These facts support bounded/keyset stage design rather than a timeout-only change; no migration deployed.

**Freshness distinction.** At 08:11:35.903912 UTC, club_match had 61,529 rows with max fetched_at=2026-12-08 17:26:50.848829 UTC; club_squad had 32,998 rows with max fetched_at=2026-12-08 06:25:00.092061 UTC. Match freshness advanced after the interrupted Dec 8 cron, but squad freshness did not. This does not prove a complete successful rebuild or a Dec 9 scheduled execution. No EXPLAIN ANALYZE or production write was run. Existing read-only EXPLAIN evidence remains the 365-day match dedup plan documented above.

**Next gate.** The bounded backfill dispatch remains blocked by missing workflow-dispatch capability in the connected tool surface; obtain an execution path that can explicitly set the three safe inputs, then run once and verify actual rows/artifact before calling it complete. In parallel, prepare bounded/keyset match and squad rebuild stages with restart, partial-stage, conflict/source-precedence regression tests in a disposable PostgreSQL instance; there is not yet isolated-stage evidence to justify a production migration. Keep FD-UI-01/02 frozen at PR #456 exact SHA and do not spend a Vercel deployment slot until one is available. Preserve separate CI, disposable PostgreSQL, Preview, production runtime, authenticated Telegram, and durable production persistence gates.

**Sources:** [PR #463](https://github.com/Aloews/sherlock-scholes-/pull/463), [PR exact checks](https://github.com/Aloews/sherlock-scholes-/commit/b91366dfb086fc22aa5265579bd113b4da9cff27/checks), [main CI](https://github.com/Aloews/sherlock-scholes-/actions/runs/48021647516), [main Rust](https://github.com/Aloews/sherlock-scholes-/actions/runs/48021647610), [Dec 9 award-candidate refresh](https://github.com/Aloews/sherlock-scholes-/actions/runs/48236595285), [Dec 9 local-AI run](https://github.com/Aloews/sherlock-scholes-/actions/runs/48247321082), [queue workflow](https://github.com/Aloews/sherlock-scholes-/blob/177197b82630e82ccd5b08da94e5eabd80c5d157/.github/workflows/profile-backfill-queue.yml), [Supabase cron/logs](https://supabase.com/dashboard/project/konoavrduynecxblqfvq/logs/postgres-logs).

**Fresh read-only EXPLAIN — 2026-12-09 08:13 UTC.** Re-ran EXPLAIN (FORMAT JSON), not EXPLAIN ANALYZE, for the current 365-day valid/non-disputed player_match_stats DISTINCT ON source query. Planner chose Unique over Incremental Sort over Index Only Scan using player_match_stats_club_refresh_idx. Estimated scan/sort input 303,471 rows; Unique output estimate 34,546 rows; scan total cost 20,246.40, incremental sort total cost 29,487.57, Unique total cost 32,522.28. This confirms the index is used but the 365-day dedup still processes roughly 303k candidate rows before downstream team-key joins and upsert. It is not measured execution time and does not prove bounded stage performance; isolate and benchmark keyset/time-sliced stages before production DDL.


## Reliability recovery observation — 2026-12-12 08:10–08:13 UTC

**Repository and PR #463.** The PR is already merged: head `b91366dfb086fc22aa5265579bd113b4da9cff27`, base-at-merge `8f472ef761884d5c30872d78cee7ab2530ac771f`, merge commit `861818352469ef36007061ef184ade0b77f76ab1`. No open inline review threads and no submitted reviews were returned. Exact PR-head pull_request workflow inventory: 11 runs, all successful; 12 jobs inspected, with queue regression and CI green. In the exact PR-head CI run, mutation succeeded; voice-check was skipped (NOT VERIFIED). Player profile run had player-photos and season-stats skipped (NOT VERIFIED). The exact-head push event additionally had local-ai-content failure; it is not a PR required check. No merge action was taken in this observation because GitHub already reports the PR merged.

**Current main evidence.** Latest repository commit returned by repository-scoped descending commit search is `f6ebe80e51a1c54b923a8d0e8fecf33bf192c406` (Dec 9 08:13:06 UTC; docs-only EXPLAIN evidence). Its push workflows: Rust Engine run [48258793157](https://github.com/Aloews/sherlock-scholes-/actions/runs/48258793157) and CI [48258793242](https://github.com/Aloews/sherlock-scholes-/actions/runs/48258793242) succeeded. CI jobs inspected: mutation, browser → Rust API → disposable PostgreSQL → fresh-context journey, frontend, Python, Qwen policy, build/typecheck, and Edge Functions all succeeded; voice-check was skipped (NOT VERIFIED). The browser journey is disposable PostgreSQL evidence, not authenticated production Telegram or durable production-state evidence. The latest commit result and main-ref file view are consistent with the Dec 9 evidence update; the connector did not expose a direct branch-ref SHA endpoint in this run.

**Live Supabase queue — read-only, observed 2026-12-12 08:10:33 UTC.** Project `konoavrduynecxblqfvq` is ACTIVE_HEALTHY (Postgres 17.6.1.127). Current counts: 7,730 pending, 5 failed, 3,313 no_data, 15,159 succeeded; 26,207 total. Pending retry distribution: 6,548 at attempts 0/max 3; 109 at 1/3; 65 at 2/3; 1,007 at 3/6; 1 at 5/6. Thus all 7,730 pending rows still have retry budget; no exhausted pending row is present in this snapshot. Five failed rows include four at 3/3 and one at 6/6. The 3,313 no_data rows were not reset or mutated. Oldest pending created_at is 2026-10-15 13:12:17.799313 UTC; oldest pending updated_at is 2026-10-22 06:51:53.921138 UTC. Compared with Dec 9 snapshot, counts are unchanged. No worker dispatch or production write was performed; claimed IDs, source provenance, per-row read-after-write, retry errors and queue movement remain NOT VERIFIED.

**Club rebuild — production cron evidence, read-only at 2026-12-12 08:10:20 UTC.** Cron job 15 (`rebuild-football-clubs`) remains active at `25 6 * * *`, command `select public.rebuild_clubs_all()`. Latest recorded run is runid 213873, Dec 8 06:25:00.091985 UTC, status `failed`, return_message `server restarted`, no end_time. The three preceding runs on Dec 5–7 (runids 205517, 208302, 211088) succeeded. Earlier observed failures include Dec 4 match UPSERT timeout (runid 202732), Dec 3 squad UPSERT timeout (199947), Dec 2 match UPSERT timeout (197162), Dec 1 squad evidence / `resolve_club_key` timeout (194377), and other historical match/prune timeouts. Therefore this fresh snapshot does **not** substantiate a current seven-consecutive-timeout failure; it shows a Dec 8 restart interruption, preceding successes, and recurring historical statement-timeout hotspots. No newer cron execution was present in the returned history.

The actual timeout contexts identify separate expensive stages: full 365-day `player_match_stats` DISTINCT ON followed by two `club_name_seen` joins and match UPSERT; full squad evidence materialization including Wikidata, current-club, match aggregation and Sports.ru slug resolution; and orphan pruning. A previous read-only EXPLAIN on Dec 9 showed Index Only Scan via `player_match_stats_club_refresh_idx` feeding Incremental Sort and Unique, estimated 303,471 input rows and 34,546 output rows (planner estimates, not measured execution). The earlier production function definitions still show monolithic `rebuild_clubs_all()` sequencing. No production DDL, timeout increase, migration, or function execution was attempted. The next engineering step remains bounded/keyset match and squad stage design with restart/partial-stage/source-precedence regression tests in isolated PostgreSQL, followed by reviewed migration only after that evidence exists.

**Limitations and gates.** Unified postgres log query for the requested interval returned no matching records; pg_cron job_run_details supplied the concrete SQL error contexts. No disposable PostgreSQL environment was provisioned in this run, so no stage implementation or regression evidence was produced. FD-UI-01/02 remains frozen at PR #456 exact SHA; no Vercel deployment was attempted. CI, disposable PostgreSQL, Preview, production runtime, authenticated Telegram, and persistent production state remain separate gates.

**Sources:** [PR #463](https://github.com/Aloews/sherlock-scholes-/pull/463), [exact PR-head queue tests](https://github.com/Aloews/sherlock-scholes-/actions/runs/46698550097), [exact PR-head CI](https://github.com/Aloews/sherlock-scholes-/actions/runs/46698549960), [current-main CI](https://github.com/Aloews/sherlock-scholes-/actions/runs/48258793242), [current-main Rust](https://github.com/Aloews/sherlock-scholes-/actions/runs/48258793157), [Supabase cron/logs](https://supabase.com/dashboard/project/konoavrduynecxblqfvq/logs/postgres-logs), [queue workflow](https://github.com/Aloews/sherlock-scholes-/blob/main/.github/workflows/profile-backfill-queue.yml).
