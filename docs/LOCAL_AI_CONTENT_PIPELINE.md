# Local AI — football digest and card decks

**Status:** code and exact-head CI verified; production deployment, migration, and live inference remain NOT VERIFIED.  
**Branch:** `feat/local-ai-digest-deck-20261130`.

## Decision

All LLM inference for the football digest, Smart Deck selection, and Smart Deck editorial copy is moved to a local Ollama process running on an ephemeral GitHub Actions runner. The model is **Qwen 2.5 3B** (`qwen2.5:3b`). No Starimg, Anthropic, OpenAI, Gemini, or other hosted LLM API is called by these flows.

“Local” here means local inference inside the worker runner, not inference on the player's phone or the maintainer's desktop. The runner downloads/caches model weights, loads Ollama, processes a bounded number of jobs, and is destroyed after the workflow finishes. Supabase remains the source of truth for queues, source data, cards, and results.

Supabase Edge Functions are intentionally limited to authentication, source validation, catalog construction, queue operations, and result validation. They do not load a model or call a hosted model endpoint.

## Runtime

- Workflow: `.github/workflows/local-ai-content.yml`.
- Trigger: every five minutes, plus manual `workflow_dispatch`.
- Runtime: GitHub-hosted Ubuntu 24.04 runner.
- Model server: Ollama at `127.0.0.1:11434`.
- Model: `qwen2.5:3b`, cached between runs with GitHub Actions cache.
- Work limit: up to four jobs per run; each inference request has a 150-second timeout.
- Concurrency: one worker run at a time; a new run does not cancel the active one.
- Secrets: existing `SUPABASE_URL` and `SUPABASE_KEY` repository secrets. No model API key or paid AI balance is used.

The worker job is disabled for pull-request events. PRs run offline contract tests only; repository secrets are never passed to code from a PR. Scheduled inference starts only after the workflow is on the default branch.

## Queue and security

Migration `20261130180000_local_ai_content_jobs.sql` creates `public.local_ai_jobs` and four service-role-only RPCs:

- `enqueue_local_ai_job` — deduplicates jobs with an explicit key.
- `claim_local_ai_job` — atomically claims one job using `FOR UPDATE SKIP LOCKED`.
- `complete_local_ai_job` — stores a result for a running job.
- `fail_local_ai_job` — retries up to three attempts, then marks the job failed.

The table has RLS enabled, and direct access is revoked from `anon`, `authenticated`, and `public`. Only `service_role` can access it. Deck jobs carry the verified Telegram player ID; every browser poll revalidates Telegram initData and checks that the requested job belongs to that player. Model results are never trusted as database identities.

A running lease older than 20 minutes is recovered by the next worker. Completed and failed queue rows older than 30 days are pruned. Polling a terminal job does not silently requeue it; a new user request or dedupe window is required.

## Digest pipeline

1. The existing PostgreSQL schedule invokes `football-digest`.
2. `football-digest` fetches configured RSS/Atom, ESPN, YouTube, Rutube, and VK sources, then persists source-backed rows in `news_items` and `goal_clips`.
3. The collector does not call an LLM. Migration `20261130183000_digest_schedule_independent_of_model.sql` removes the old hosted-model budget gate from the source-collection schedule; a depleted AI allowance can no longer suppress RSS ingestion.
4. The local worker scans for new rows without `summary_short` or `title_generated`, and queues bounded batches.
5. Qwen writes a short article summary or cleans a video title; the worker patches only the relevant enrichment column.
6. When the user requests the digest summary, `digest-summary` hashes the source topics and match results, checks the cache, then queues `digest_summary`. The client polls with one stable request ID until the worker stores the summary in `digest_summary`.

The model sees source text as untrusted data. The prompts prohibit inventing scores, dates, fees, names, transfers, or details absent from the source. Numeric match scores are stripped again after generation. Feed collection remains available even when local inference is delayed or fails.

## Smart Deck pipeline

1. The Edge Function validates Telegram initData and consumes the existing per-player builder quota.
2. New football players are discovered from existing source-backed integrations (including Wikidata/roster data); CityFootball imports remain source-backed. The model does not invent or create player records.
3. The function loads the canonical card catalog, applies explicit category/position/discovery constraints, ranks relevant candidates, and sends a compact allowlist of up to 100 card IDs plus football metadata to the local queue.
4. Qwen selects and orders IDs from that allowlist. It cannot return arbitrary player identities.
5. The browser polls the job through the Edge Function. Each poll repeats Telegram verification and owner scoping.
6. Before returning cards, the Edge Function reloads the selected IDs from `cards`, requires them to still be active, and reapplies explicit category/position constraints. Photos and names are returned from the canonical database, not from model output.

The Smart Deck home panel, room-deck editor, and standalone deck picker use the same async client helper. Team/roster imports that already come from a verified CityFootball source bypass model selection.

Smart Deck editorial copy is also queued locally. The server validates card IDs, news evidence and stats before putting facts into the queue; Qwen can write the title/hook/rationale but cannot add cards or factual claims.

## Failure behavior

- Missing or invalid Telegram identity is rejected before deck job creation.
- Missing source catalog or database errors fail closed.
- The model may only choose known card IDs; fewer than three verified IDs is a failure, not a fabricated fallback.
- Jobs retry at most three times. Failed article/video enrichment is marked as attempted with an empty value so the same bad item is not retried on every five-minute run.
- Failed digest or deck jobs return a visible error; they are not reported as successfully generated.
- If the worker is delayed, digest source ingestion still works and the deck/digest UI continues to show its loading/error state rather than invented data.

## Candidate verification — 2026-11-30

**Exact candidate SHA:** `9c89f46106802f216fb3a86f16b49a559d5d68f4`  
**PR:** [#459](https://github.com/Aloews/sherlock-scholes-/pull/459) (Draft; not merged).

| Gate | Workflow run | Result |
|---|---:|---|
| General CI: TypeScript build, frontend tests, translations, Deno Edge Function checks, Python tests | [46490267710](https://github.com/Aloews/sherlock-scholes-/actions/runs/46490267710) | PASS |
| Rust Engine: PostgreSQL migration chain/parity, Clippy, API/lifecycle tests, RLS, release binary | [46490267675](https://github.com/Aloews/sherlock-scholes-/actions/runs/46490267675) | PASS |
| Deck/squad filter regression | [46490267656](https://github.com/Aloews/sherlock-scholes-/actions/runs/46490267656) | PASS |
| Smart Deck intent regression | [46490267593](https://github.com/Aloews/sherlock-scholes-/actions/runs/46490267593) | PASS |
| Player stats SQL regression | [46490267584](https://github.com/Aloews/sherlock-scholes-/actions/runs/46490267584) | PASS |
| Transfer refresh queue regression | [46490267713](https://github.com/Aloews/sherlock-scholes-/actions/runs/46490267713) | PASS |
| Accumulator settlement regression | [46490268025](https://github.com/Aloews/sherlock-scholes-/actions/runs/46490268025) | PASS |
| Room code concurrency regression | [46490268094](https://github.com/Aloews/sherlock-scholes-/actions/runs/46490268094) | PASS |
| Room code regression | [46490267685](https://github.com/Aloews/sherlock-scholes-/actions/runs/46490267685) | PASS |
| Dynamic player discovery regression | [46490267607](https://github.com/Aloews/sherlock-scholes-/actions/runs/46490267607) | PASS |
| RPL standings source regression | [46490267837](https://github.com/Aloews/sherlock-scholes-/actions/runs/46490267837) | PASS |

The offline worker contract tests passed in the Python CI job; they do not call Ollama and do not prove a live model inference. Mutation testing and the voice check were skipped by their configured workflow conditions, so neither is counted as PASS.

### Still required before users are served by local inference

- [ ] Merge the reviewed code to the default branch.
- [ ] Apply migrations `20261130180000_local_ai_content_jobs.sql` and `20261130183000_digest_schedule_independent_of_model.sql` through the controlled migration process.
- [ ] Deploy the changed Edge Functions.
- [ ] Observe a scheduled worker run that installs/loads `qwen2.5:3b`, claims a real queued job, and writes a result.
- [ ] Verify a real digest request and a real Telegram-authenticated Smart Deck request, including PostgreSQL read-after-write and owner isolation.

No deployment, migration, production write, or live inference was performed by the PR verification above.

## Verification required before production

- [ ] GitHub Actions local worker contract tests pass.
- [ ] General CI, frontend typecheck/build, nine-locale checks, and Deno Edge Function type checks pass on the exact PR SHA.
- [ ] Apply both SQL migrations through the controlled migration process.
- [ ] Deploy the four changed Edge Functions through the existing Supabase deployment workflow.
- [ ] Confirm the first scheduled worker run loads `qwen2.5:3b`, claims a job, and writes the expected database result.
- [ ] Exercise an authenticated Telegram digest request and a deck prompt end-to-end.
- [ ] Verify owner isolation, retries, terminal failures, and read-after-write in PostgreSQL.
- [ ] Confirm no digest/deck Edge Function references a hosted LLM key or SDK.

No production migration, Edge Function deployment, production database write, or production AI call was performed as part of this branch.
