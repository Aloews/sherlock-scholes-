# Local AI — football digest and Smart Deck

**Implementation:** merged in PR [#459](https://github.com/Aloews/sherlock-scholes-/pull/459).  
**Merge commit:** `3d80ec22066a4385c1677a40a7f2c9956b8abfaa`.  
**Production state (2026-12-02):** the three required SQL migrations are applied and the four Edge Functions have been redeployed from the repository's local-queue implementation. Production versions are `smart-deck-builder` v17, `smart-deck-editorial` v4, `digest-summary` v26, and `football-digest` v36. The Ollama worker has not yet completed a verified production job; this change enables its five-minute schedule on `main`.

## Architecture

Inference uses Ollama with `qwen2.5:3b` on an ephemeral GitHub-hosted Ubuntu runner. “Local” means local to that short-lived worker, not to the player's phone or the maintainer's computer. Supabase remains the source of truth for queue records, source content, canonical cards, and results.

The Edge Functions handle authentication, source validation, catalog construction, queue operations, and result validation. They do not execute a hosted LLM. No Starimg, OpenAI, Anthropic, or Gemini model API is used by these flows.

## Processing boundary

The worker is bounded to four jobs per run, with a 150-second per-inference timeout and one non-cancelling concurrency group. It claims jobs using PostgreSQL RPCs, and stores successful results back in Supabase.

**Release control:** the scheduled worker runs every five minutes on `main` after the production migrations and Edge Functions are deployed. Manual processing is still opt-in through `enable_processing=true`. A main-branch push that changes the worker contract files runs only the offline unit-test job. The production job remains restricted to schedule or an explicit manual dispatch, never to push or pull-request events. A non-cancelling concurrency group prevents overlapping queue consumers.

Pull-request validation runs offline contract tests and must not load Ollama or receive production database secrets.

## Queue and security

Migration `20261130180000_local_ai_content_jobs.sql` creates `public.local_ai_jobs` and the service-role-only RPCs:

- `enqueue_local_ai_job` — deduplicates jobs.
- `claim_local_ai_job` — atomically claims one job with `FOR UPDATE SKIP LOCKED`.
- `complete_local_ai_job` — stores a result for a running job.
- `fail_local_ai_job` — retries up to three attempts, then marks the job failed.

The table has RLS enabled and direct access revoked from `anon`, `authenticated`, and `public`. Only `service_role` can access the queue. Deck jobs carry the verified Telegram player ID; every browser poll revalidates Telegram initData and owner scope. Model output is never accepted as database identity.

Running leases older than 20 minutes are recovered by the next worker. Completed and failed queue rows older than 30 days are pruned.

Migration `20261201120000_local_ai_clip_title_candidates.sql` adds a separate service-role RPC for local clip-title candidates. It intentionally bypasses the legacy paid-model auto-switch; the local worker must not be coupled to a paid-model budget setting.

## Digest pipeline

1. The scheduled PostgreSQL function calls `football-digest`.
2. The Edge Function collects configured RSS/Atom, ESPN, YouTube, Rutube, and VK sources, and persists source-backed rows in `news_items` and `goal_clips`.
3. Migration `20261130183000_digest_schedule_independent_of_model.sql` removes the hosted-model budget gate from the source-collection schedule.
4. The worker scans for rows without `summary_short` or `title_generated`, and enqueues bounded batches.
5. Qwen writes article summaries and normalized clip titles. The worker verifies that exactly one source row was changed before a job can be marked complete.
6. On demand, `digest-summary` hashes source topics and match results, checks the cache, queues `digest_summary`, and exposes an owner-scoped polling flow.

News candidate selection inspects a bounded window and skips invalid/short rows rather than letting the newest unusable rows starve valid content. The prompt treats headlines and descriptions as untrusted source data. The worker is not an ingestion authority and must not invent scores, dates, fees, names, transfers, or source details.

## Smart Deck pipeline

1. The Edge Function verifies Telegram initData and consumes the existing per-player builder quota.
2. Players are discovered through source-backed integrations. CityFootball team/roster imports remain source-backed.
3. The server builds a canonical card catalog and sends an allowlist of card IDs and metadata to the local queue.
4. Qwen selects and orders IDs from that allowlist. It cannot create player records or arbitrary card IDs.
5. The browser polls the job through the Edge Function. Each poll repeats Telegram verification and owner scoping.
6. Before returning cards, the Edge Function re-reads the selected IDs from `cards`, requires them to remain active, and reapplies category/position constraints.
7. Smart Deck editorial copy is queued locally; factual candidates and IDs are server-supplied and revalidated.

When importing a verified CityFootball roster into an existing room deck, existing selected card IDs are preserved and combined with discovered canonical IDs up to the target size.

## Why the first implementation was not a production release

The original PR's pre-merge tests proved code-level contracts, not production activation. This release has now applied the three queue/feed migrations and deployed all four dependent Edge Functions. Before this worker change, the schedule still required an external repository variable; an unset variable left the queue without a consumer. The schedule now runs on `main` automatically, while push/PR events remain offline-only and manual dispatch remains opt-in. The first successful scheduled run is still required as proof of live Qwen inference and read-after-write.

The first post-merge run exposed an unrelated but actionable data-pipeline defect: `player-profile-data` timed out while sorting/scanning the large `player_season_stat` table to find the newest season. Production reported PostgreSQL `57014 statement timeout`. At audit time, that table had approximately 888,373 estimated rows (about 189 MB), and its indexes did not include a leading `season_id` index. The card-level `player_stats_checked_at` field already records successful refresh attempts, including valid empty/retired-player responses; it is the cheaper and more reliable scheduling checkpoint. The remediation removes the redundant stats-table scan and separates offline tests from live collection so a normal push or migration no longer starts a 1,200-player production batch.

## Production release gates

Production Supabase project: `konoavrduynecxblqfvq`.

Production Supabase project: `konoavrduynecxblqfvq`.

Applied in Production on 2026-12-02:

- [x] `20261130180000_local_ai_content_jobs.sql`
- [x] `20261130183000_digest_schedule_independent_of_model.sql`
- [x] `20261201120000_local_ai_clip_title_candidates.sql`

The new queue table is present with RLS enabled. Read-only privilege checks confirm the queue RPCs are executable by `service_role` and not by `anon` or `authenticated`.

Production Edge Functions were redeployed from the `main` source files:

| Function | Deployed version |
|---|---:|
| `football-digest` | 36 |
| `smart-deck-builder` | 17 |
| `smart-deck-editorial` | 4 |
| `digest-summary` | 26 |

**Still required for end-to-end acceptance:**

- [ ] Merge the scheduled-worker activation change so the five-minute job actually runs on `main`.
- [ ] Verify an Ollama worker loads `qwen2.5:3b`, claims an actual queued job, writes a result, and marks the job complete.
- [ ] Verify PostgreSQL read-after-write for digest summary, article summary, clip title, and editorial cache.
- [ ] Exercise a Telegram-authenticated Smart Deck request; verify canonical returned cards, preserved current selections, and owner isolation.
- [ ] Exercise retry, terminal failure, stale-lease recovery, and duplicate enqueue behavior.
- [ ] Record the exact Actions run, job report, and database evidence. Offline CI is not evidence of live inference.

## Exact verification evidence

PR #459 feature branch head: `75b07ed5e09f7bb5d473f659e49f586ee3ece29d`.

Pre-merge exact-head checks:
- [General CI](https://github.com/Aloews/sherlock-scholes-/actions/runs/46650414209) — success.
- [Rust Engine](https://github.com/Aloews/sherlock-scholes-/actions/runs/46650413995) — success.
- Nine focused regressions — success: Smart Deck intent, RPL standings, player stats SQL, accumulator settlement, dynamic player discovery, room-code concurrency, transfer refresh queue, room-code, and deck/squad filters.

Post-merge checks on exact `main` SHA `3d80ec22066a4385c1677a40a7f2c9956b8abfaa`:
- [General CI](https://github.com/Aloews/sherlock-scholes-/actions/runs/46652304300) — success.
- [Rust Engine](https://github.com/Aloews/sherlock-scholes-/actions/runs/46652304558) — success.
- Focused regressions — success: [Smart Deck intent](https://github.com/Aloews/sherlock-scholes-/actions/runs/46652304850), [player stats SQL](https://github.com/Aloews/sherlock-scholes-/actions/runs/46652304275), [dynamic player discovery](https://github.com/Aloews/sherlock-scholes-/actions/runs/46652304792), [transfer refresh](https://github.com/Aloews/sherlock-scholes-/actions/runs/46652304351), [accumulator](https://github.com/Aloews/sherlock-scholes-/actions/runs/46652304587), [room-code concurrency](https://github.com/Aloews/sherlock-scholes-/actions/runs/46652304315), [room-code](https://github.com/Aloews/sherlock-scholes-/actions/runs/46652304360), [deck/squad filter](https://github.com/Aloews/sherlock-scholes-/actions/runs/46652304731), and [RPL standings](https://github.com/Aloews/sherlock-scholes-/actions/runs/46652304240).
- [player-profile-data](https://github.com/Aloews/sherlock-scholes-/actions/runs/46652304567) — failed on PostgreSQL statement timeout described above.
- [local-ai-content](https://github.com/Aloews/sherlock-scholes-/actions/runs/46652299401) — failed at workflow orchestration level; GitHub returned zero jobs for that run, so no worker inference was attempted.

The remediation PR's checks and resulting SHA must be recorded here after they finish. Do not reuse the pre-merge SHA or report an offline test as proof of live inference.
