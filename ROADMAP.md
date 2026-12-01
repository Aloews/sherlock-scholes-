# Product Roadmap

**Last evidence review:** 2026-11-30  
**Current delivery objective:** complete and independently accept the Football Dynasty FD-UI-01/02 vertical slice.  
**Release authority:** [Project Completion Control](docs/PROJECT_COMPLETION_CONTROL.md).  
**Current evidence:** [Project Execution Map](docs/MAP.md) and [Reliability Audit](docs/DEVELOPMENT_RELIABILITY_AUDIT_2026-11-30.md).

## P0 — Close the current Football Dynasty release gate

Do not start FD-UI-03, add parallel feature branches, or expand the simulation while this gate remains open.

1. Preserve the canonical candidate: PR #456, branch `work/fd-ui-browser-acceptance-20261129`, SHA `a93bdc3b41d4a822665d79323827feaf40294159`.
2. Keep the candidate frozen. Its general CI, Rust engine CI, and real Chromium → Axum API → disposable PostgreSQL browser E2E passed on that exact SHA. Record skipped checks as NOT VERIFIED, not PASS.
3. Respect the Vercel Hobby quota rejection. The exact-SHA Preview creation returned HTTP 402 `api-deployments-free-per-day` with `retryAfter=86400`; do not retry before the provider's window expires or try to bypass the same quota through another interface.
4. After the quota clears, create one Preview for the unchanged candidate SHA. Verify the resulting deployment's SHA and READY state; then test `/health/live`, `/health/ready`, real Telegram `initData`, campaign create/read, lineup and training mutations, calendar advancement, event handling, owner isolation, and database read-after-write/reload.
5. Keep production and Preview evidence separate. Production currently returns 200 for liveness and database readiness; this does not prove that the candidate Preview or authenticated campaign journey is accepted.

**Exit condition:** independent QA completes the authenticated user flow against the exact deployed candidate and confirms durable PostgreSQL state after a fresh session. Only then may FD-UI-01/02 be accepted and FD-UI-03 enter scope.

## P1 — Runtime and data integrity

After the candidate deployment is available:

- Keep the Vercel container readiness path observable. A READY build is not proof that the Rust process is running or connected to PostgreSQL.
- Reconcile production training state: the read-only snapshot on 2026-11-30 showed 0 rows in `fd.player_training_plans` and `fd.player_training_log`. Verify the intended user flow before changing production data.
- Preserve owner-scoped RLS, idempotency, transaction boundaries, and duplicate/retry protections. Add regression tests for any reproduced defect.
- Review the Supabase RLS-disabled advisory for `public.profile_backfill_claim_cursor` against its actual grants and SECURITY DEFINER worker boundary before considering production DDL.

## P2 — Product quality and measured football value

Only after the P0 release gate is closed:

- Improve the Alias onboarding, room lifecycle, reconnect, rematch, and retention using measured usage and failure data.
- Improve player, club, squad, match, and competition coverage with source provenance and freshness indicators.
- Evaluate forecasts using time-correct snapshots, calibration, Brier score/log loss, coverage, and baseline comparison.
- Improve Football Dynasty depth in small accepted vertical slices: club/financial consequences, rivals, family relationships, succession, season progression, and match intelligence.

## P3 — Future work

Ideas, new providers, broad rewrites, additional agent networks, and unrelated product expansions remain backlog items until the active objective is accepted. Agent count, commit count, workflow count, and deployment count are not delivery metrics.
