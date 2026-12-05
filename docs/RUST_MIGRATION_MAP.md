# Sherlock Rust Migration Map

## Target architecture

Sherlock Scholes uses one Rust backend service, not one server per product domain:

- `services/football-dynasty` is the Axum process and deployment unit.
- `services/sherlock-core` owns pure, deterministic game-domain rules.
- `src/alias.rs`, `src/api.rs`, and `src/simulation.rs` are domain modules mounted in the same router.
- `AppState` provides one PostgreSQL pool and a shared Telegram identity verifier.
- Data collection is added as Rust modules/binaries under `services/football-dynasty/src/collectors`; it does not create another HTTP service or database.

The frontend remains a Telegram WebView adapter. It sends signed Telegram initData to Rust for state-changing operations and retains only read paths/realtime subscriptions that are already client-facing. WASM is not a default target for network, authentication, PostgreSQL, or provider I/O.

## Completed in the current draft

### Alias lifecycle

- The unfinished `sherlock-core` crate was restored selectively from the stale PR #391 branch, on top of current `main`. The old branch was not merged wholesale.
- Alias handlers are isolated in `alias.rs` and mounted in the same Axum router as campaign/simulation APIs.
- Round planning, start, activation/card dealing, card decisions, round completion, and voice-loss pause/resume go through authenticated Rust endpoints.
- The browser no longer owns Alias lifecycle writes or card-dealing decisions.
- PostgreSQL lifecycle fixtures and authenticated API integration tests are restored; PR CI runs them against an isolated PostgreSQL instance.

## Production collector migration

### ESPN player-match statistics — first Rust worker slice

Entry point: `cargo run --release --manifest-path services/football-dynasty/Cargo.toml --bin espn_stats -- --days N`.

Provider endpoints and semantics are unchanged:

- Scoreboards: ESPN soccer scoreboard by league and calendar month.
- Match payloads: ESPN summary endpoint by event ID.
- Database: `public.player_match_stats`, source `espn`.
- Idempotency: unique key `(card_id, match_date, tournament)`; PostgREST merge-duplicates upsert in bounded batches.
- Matching: exact normalized player names only. Diacritic folding, Latin-to-Cyrillic transliteration, token sorting, and current-club/women's unique-name eligibility are retained. Fuzzy matching is intentionally forbidden.
- Unknown minutes remain SQL `NULL`; ESPN roster flags do not provide substitution timestamps.
- Incomplete provider payloads fail the affected league rather than being interpreted as an empty match day.
- The existing post-collection RPCs remain in the daily schedule: `rebuild_club_matches`, `refresh_stats_planner`, and `refresh_player_rating_cache`.

The daily ESPN refresh workflow keeps its existing schedule and now invokes the Rust worker. The women's 365-day backfill calls the same Rust collector, while the existing coverage gate and award-candidate snapshot builder remain in Python pending their own tested port. Pull-request runs validate code but never execute production writes.

### ESPN national-team fixtures — Rust API slice

- The former `football-national` Edge handler is implemented at `POST /api/v1/collectors/espn/national-fixtures` in the same Axum process.
- It keeps the existing ESPN scoreboard endpoint, league registry, event ID contract, `espn:` fixture ID namespace, `apply_espn_fixtures(jsonb)` write RPC, the 12-second per-request timeout, and the 100-second run budget.
- `calendar` still scans previous/current/next calendar month; `scores` still queries only leagues in the four-hour-back / fifteen-minute-forward live window and the relevant month(s). Scheduled 0–0 values are never written as a score; a played score is retained when later provider responses omit it by the existing SQL upsert contract.
- The Rust route validates the existing Vault bearer through `verify_fixtures_invoke_key(text)`; the secret is never returned to Rust from Vault. League lookup and writes run transactionally as `fd_runtime`.
- The new service migration `0020_national_fixtures_rust_api.sql` changes only the destination inside the existing `fetch_national_fixtures(text)` cron dispatcher. The existing `fetch-national-fixtures` and `fetch-national-scores` schedules are not recreated or retimed.
- Production remains on the existing Edge target until the Rust deployment is promoted and a dry-run reconciliation verifies event IDs, row counts, source provenance and score monotonicity.

### Player honours — Rust scheduled collector (PR implementation)

Entry point: `cargo run --release --manifest-path services/football-dynasty/Cargo.toml --bin player_honours -- --limit 800 --apply`.

- The Rust worker reads active player/women cards ordered by fame, fetches the same Russian Wikipedia API wikitext source, and preserves the 1.1-second request pacing plus transient-error backoff.
- Parsing preserves honours-section boundaries, personal/team classification, player/manager roles, count extraction, duplicate-section de-duplication, and additive aggregation across distinct clubs.
- Structured `facts.honours` and legacy `facts.titles` are merged without dropping existing entries or external source provenance. Empty/missing source pages never clear existing data.
- The workflow retains `20 5 * * *` (05:20 UTC), the initial fame-ordered 800-card window, and the rolling 800-card catalogue window. Both scheduled writes now invoke the Rust binary in this branch; PR validation retains the Python parser as the regression oracle and also runs Rust formatting and collector tests.
- The worker is dry-run by default; writes require both `--apply` and `APPLY=1`. Production cron promotion is still gated on exact-head CI and a controlled source/data reconciliation; no production writes are claimed from this PR.

### Forecast virtual bankroll — Rust RPC worker

Entry point: `cargo run --release --manifest-path services/football-dynasty/Cargo.toml --bin paper_bankroll`.

- The worker keeps the original RPC order: `settle_llm_paper_bankroll` completes before `train_llm_paper_policy` starts.
- It preserves the same PostgREST endpoints, service-role authentication, empty JSON request bodies, 30-second per-call timeout, and response normalization (first array row, otherwise the original value).
- The forecast workflow keeps its `40 5 * * *` schedule and Monday-only training step. Only the virtual-bankroll invocation has moved from Python to Rust.
- The wider NumPy forecast pipeline (training, grading, calibration, selection) and the separate forecast-duel model remain Python pending differential numerical tests; they are not represented as migrated by this worker.

## Remaining production Python jobs

The following scheduled jobs still need individual vertical-slice ports. Their source providers, request budgets, schema/RPC contracts, and schedule must be captured before changing execution:

| Existing workflow | Existing schedule (UTC) | Current responsibility | Migration boundary |
|---|---:|---|---|
| `daily-enrich.yml` | 05:00 | Daily card/profile enrichments: Wikidata, Transfermarkt, Soccerwiki, crests, descriptions, pageviews, fame and roster builders | Split by provider and output table; do not merge unrelated enrichers into one transaction |
| `soccerwiki-roster-refresh.yml` | 00:10 | Soccerwiki squad/roster refresh | Preserve source IDs, player-to-club mapping and roster replacement rules |
| `player-stats.yml` | 04:40 | Sports.ru collection and resolution | Keep source provenance distinct from ESPN rows; retain resolver ordering and stats refresh RPCs |
| `espn-results-refresh.yml` | 04:00 | ESPN player stats | Rust collector is the first port; downstream SQL RPCs remain unchanged |
| `women-stats-backfill.yml` | 01:00 | Women's ESPN 365-day coverage and award-candidate snapshot | Rust handles ESPN ingestion; coverage gate and candidate ranking still need porting |
| `player-honours.yml` | 05:20 | Card honours builder | Preserve source priority, chronology and idempotent card updates |
| `forecast.yml` | 05:40 | NumPy forecast training/grading/calibration/picking and duel retraining | Virtual-bankroll RPC worker is Rust; preserve model version, fixtures cut-off, settlement and accounting invariants while porting the model pipeline |
| `player-market-value-refresh.yml` | 07:00 | Transfermarkt player values and young-talent refresh | Respect source rate limits and data provenance |
| `multimarket-odds-collection.yml` | 07:20 | The Odds API collection | Preserve the credit ledger and minimum live-score reserve; never broaden market requests without budget proof |
| `player-profile-data.yml` | 03:00, 11:00, 19:00 | Transfermarkt/Soccerwiki profile enrichment | Preserve per-provider checkpoints, retry windows and field-level provenance |
| `profile-backfill-queue.yml` | Every 4 hours at :17 | Profile backfill queue | Preserve leases, retry count, and dead-letter behavior |

## Deployed Supabase Edge Functions

The production project currently has 14 active functions. They are not interchangeable with cron collectors:

| Function | Domain | Porting constraints |
|---|---|---|
| `football-scores-espn` | Live scores | Rust route exists at `POST /api/v1/collectors/espn/live-scores` in the same API. It validates the existing pg_cron Vault token without exporting it, queries `espn_leagues_in_play`, then calls `apply_espn_scores` under `fd_runtime`. The branch migration switches `fetch_espn_scores()` to this route while keeping the five-minute schedule unchanged; production switch remains gated on a healthy production Rust deployment. Preserve existing-fixture-only matching and completion monotonicity. |
| `football-fixtures` | Fixture feed | Preserve source adapters, fixture identity resolution, date windows, and no-duplicate rules |
| `football-odds` | Odds | Preserve The Odds API credit ledger and live-score reserve |
| `football-national` | National-team data | Rust collector is implemented at `POST /api/v1/collectors/espn/national-fixtures`; the branch migration redirects the existing two pg_cron modes without changing their schedules. Production cron destination remains on Edge until exact-head deployment and a provider-data reconciliation are complete. |
| `football-digest`, `digest-summary` | Digest generation | Preserve cron cadence, source windows and public response contracts |
| `assistant-bot`, `smart-deck-builder`, `smart-deck-editorial` | AI/card discovery | Preserve prompt/model routing, Telegram identity, budget limits, and output schema |
| `product-factory-llm-proxy` | LLM proxy | Preserve provider key isolation, rate limits, and model routing |
| `live-streams`, `livekit-token` | Realtime/voice | Keep short-lived token issuance and abuse controls; evaluate regional latency before moving off Edge |
| `tg-pay` | Telegram Stars payments | Preserve signature verification, idempotency, reconciliation and payment audit trail |
| `amateur-logo` | Image generation/storage | Preserve storage bucket, generation auth and object lifecycle |

The live-scores and national-fixtures Edge Functions are deliberately not folded into the ESPN player-stat worker: each has a separate input set, RPC, schedule, and side-effect contract. Both now have routes in the same Rust API process and reuse the existing Vault bearer without exposing the secret. Their branch migrations change only the HTTP destination; the existing pg_cron schedules remain unchanged. The Edge Functions remain deployed as rollback targets until production observation and source-data reconciliation confirm the Rust routes.

## Client-side / WASM boundary

WASM is appropriate only for deterministic CPU-bound algorithms where profiling shows browser cost matters and the module can be built for the Telegram WebView target. It is not appropriate for secrets, provider HTTP calls, auth validation, database access, realtime sockets, payment flows, or server-owned game transitions. The current Alias transition to a Rust API removes duplicated business rules without introducing a second WASM copy.

## Acceptance gate for every port

1. Capture the old source/provider, schedule, schema, RPC, auth and retry contract.
2. Add shared JSON fixtures and differential tests against representative old outputs.
3. Add Rust unit tests, Clippy, formatting and no-secret static checks.
4. Run against isolated PostgreSQL with the real schema/migrations/RLS and prove idempotency, rollback, and concurrency.
5. Verify the API with real auth, then reload state from a fresh process/client.
6. Verify preview deployment and its runtime logs before any production change.
7. Switch the production schedule only after a same-provider dry run has reconciled row counts and source provenance; keep rollback path explicit.

Production migrations, secret changes, live provider writes and production schedule changes must not be inferred from a green unit test or a successful build.
