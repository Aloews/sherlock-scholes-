# Sherlock Scholes — Development Reliability Audit

**Audit date:** 2026-11-30  
**Repository:** `Aloews/sherlock-scholes-`  
**Main SHA:** `467cccf51ccf97283c4005defce397014eb06de5`  
**Canonical active candidate:** [PR #456](https://github.com/Aloews/sherlock-scholes-/pull/456), branch `work/fd-ui-browser-acceptance-20261129`, SHA `a93bdc3b41d4a822665d79323827feaf40294159`.

## Executive conclusion

The dominant delivery failure is integration and evidence-control debt, not a lack of implementation activity. The repository has parallel candidate branches, overlapping draft PRs, historical project-map sections, and deployment status signals that are not reliably tied to the commit being accepted. This makes it possible to do real work and pass real tests while the team still cannot state unambiguously what is integrated, deployed, and usable.

The immediate objective remains one narrow vertical slice: close Football Dynasty FD-UI-01/02. Do not extend into FD-UI-03 or introduce another agent framework until the candidate is deployed and independently accepted.

## Verified baseline

- Main is `467cccf51ccf97283c4005defce397014eb06de5`.
- The repository tree contains 1,276 entries: 411 TypeScript files, 18 Rust files, 295 Supabase migrations, and 33 GitHub Actions workflows.
- At least 30 PRs were visible in the open-PR listing. Multiple open drafts concern the same Football Dynasty and agent-delivery work.
- Main has a Vercel Production deployment in state `READY`: `dpl_6CTeBL77HPa3ULkGR1xxDGnGf75j`, tied to main SHA `467cccf51ccf97283c4005defce397014eb06de5`.
- PR #456 remains Draft and its current head is `a93bdc3b41d4a822665d79323827feaf40294159`.

## What is actually proven on PR #456

All three core checks passed on the same candidate SHA `a93bdc3b41d4a822665d79323827feaf40294159`:

| Gate | Workflow run | Result | Scope |
|---|---:|---|---|
| General CI | 46465159620 | PASS | Frontend tests/build/typecheck, Python tests, Edge Function checks, Qwen agent-policy tests |
| Rust Engine | 46465159684 | PASS | Rust build/tests and PostgreSQL-backed service checks from the workflow |
| Browser E2E | 46465159900 | PASS | Real Chromium, Vite frontend, Axum API, disposable PostgreSQL, fresh-context reload and direct DB assertions |

The browser job was `142011731087`. It created a campaign in the UI, edited a full 11-player XI and 7-player bench, persisted a 4-4-2 lineup, assigned team and individual training plans, reloaded in fresh browser contexts, advanced the in-game calendar, and queried the disposable PostgreSQL database for persisted rows. The PR also adds the missing lineup replacement interaction and preserves the Squad tab while the calendar advances.

The evidence is meaningful, but bounded:
- PostgreSQL was disposable CI infrastructure, not the production database.
- The identity verifier was a deterministic test-only function, not the production Vault-backed Telegram verifier.
- The mutation job was skipped because the PR is Draft.
- The voice check was skipped because no live endpoint was configured.
- The run does not prove that the candidate is deployed or that production Telegram authentication and runtime work.

## Root causes of inaccurate status and slow delivery

### 1. No authoritative, continuously accurate delivery record

The existing `docs/project-control.yml` in the control PR still named an old candidate SHA `cfb5ea7...` and reported browser/Rust workflows as in progress, while the actual current PR head is `a93bdc3...` and its core workflows are complete. A stale record can send the next contributor to rerun finished checks or work on the wrong branch.

**Correction applied:** updated the registry with the current exact SHA, three workflow run IDs, skipped gates, deployment mismatch, and explicit remaining blockers.

### 2. Multiple PRs represent overlapping parts of one acceptance goal

The open PR set includes:
- #456 — current FD-UI-01/02 browser acceptance candidate;
- #453 — earlier idempotency/replay tests that overlap coverage now present in #456;
- #451 — earlier squad/training work, based on another feature branch rather than directly on main;
- #457 — an exact-SHA completion-comment workflow;
- #458 — project completion control;
- #449 — a broad specialist-agent framework.

These are not all bad changes, but keeping them as separate competing delivery tracks increases review load, duplicated checks, conflicting documentation and uncertainty about the canonical implementation. Stacked PRs also make the merge dependency chain harder to see.

**Recommendation applied to the control policy:** one canonical candidate per objective, one implementation owner, one writer per overlapping path set, no replacement PR without explicitly superseding the old one, and no new vertical slice until the current one is accepted or safely blocked.

### 3. Deployment status is not bound to the exact candidate commit

The current Vercel status on PR #456 links to deployment `dpl_AwBN7dKjJsufQCAbXPX44Yu5rt2x`. Its deployment metadata identifies Git SHA `7d6d18dcac838b3ce3c1409be79c967777e4a98a`, not candidate SHA `a93bdc3b41d4a822665d79323827feaf40294159`. The deployment list returned no record for the candidate SHA. Separately, main has a READY Production deployment for SHA `467cccf...`.

There are also recent canceled preview deployments. Other PRs had successful-looking Vercel status links while the corresponding deployment records were canceled. A status badge or deployment URL alone therefore cannot establish that the reviewed code is running.

**Correction applied:** the completion policy now requires checking Vercel deployment state and exact Git SHA. Vercel's `target: null` denotes the default Preview environment; it is not itself a missing-target failure. A different SHA, canceled deployment, or mere green status is not accepted as candidate runtime proof.

### 4. Code acceptance and production acceptance were conflated

The exact-head browser test now proves the FD-UI journey against real application components and a real Rust API plus disposable PostgreSQL. It does not prove production database writes, the live Telegram verifier, production API routing, or the currently deployed application.

**Correction applied:** the registry separates general CI, Rust CI, browser E2E, disposable PostgreSQL evidence, candidate deployment, and production runtime. Missing evidence is explicitly `NOT_VERIFIED`.

### 5. The project map has historical sections that now conflict with current evidence

`docs/MAP.md` includes old FD-UI-01/02 pending statements, a historical data scoreboard dated 2026-11-07, and an earlier candidate SHA in the newer acceptance section. `docs/football-dynasty/IMPLEMENTATION_PLAN.md` and `docs/MAP.md` describe production migration status at different scopes and dates; a reader cannot easily distinguish “applied to the production schema” from “not deployed as part of this candidate.” Root `README.md` and `ROADMAP.md` still describe the early Alias MVP and do not index the current product areas.

**Action recorded:** blocker `SS-DOC-001` is tracked in the machine-readable registry. After the runtime gate closes, consolidate status into one dated matrix and label old metric snapshots as historical. Avoid rewriting architecture docs during the current acceptance run.

### 6. The project has too many delivery mechanisms for the current stage

The repo has 33 workflows and several agent-related PRs. Some automation is useful, but a workflow that reports status cannot replace the underlying implementation, reviewer, deploy, or runtime smoke test. Building more orchestration before the product slice is deployed risks creating more process than delivery.

**Recommendation:** retain only the automation that reduces a demonstrated repeated failure. The #457 completion notifier may later reduce manual checking, but it does not deploy, merge, or verify production. Do not add a new worker, dashboard, or agent network as a substitute for closing #456.

## Applied operating changes

The project-control policy and registry now enforce:

1. One primary objective and one canonical release candidate.
2. No overlapping feature PRs or next slice while FD-UI-01/02 is awaiting runtime acceptance.
3. Exact-SHA evidence for each CI and test layer.
4. Explicit distinction between disposable database, preview, production schema, and production runtime.
5. Deployment acceptance only when Vercel state is READY and deployment metadata SHA exactly matches the candidate SHA and the target environment is correct.
6. Skipped checks remain `NOT_VERIFIED`.
7. One blocker record with an owner and a concrete next action rather than optimistic “almost ready” language.
8. Deployment batching instead of preview creation for every intermediate commit.

## Current decision and next action

**Code/CI/browser acceptance:** PASS on PR #456 SHA `a93bdc3b41d4a822665d79323827feaf40294159`.

**Candidate deployment and live runtime:** NOT VERIFIED. The available Vercel deployment is for a different SHA. Main's Production deployment record is `READY` at the older main SHA, but this deployment state does not establish API/container health and does not contain this candidate.

**Production persistence and Telegram smoke:** functional read-after-write and authenticated Telegram flows are NOT VERIFIED. A read-only count snapshot found 1 campaign, 4 teams, 76 players, 12 fixtures, 0 training plans and 0 training logs. No production writes or migrations were performed.

**Next action:** keep FD-UI-01/02 as the only active product objective. Resolve the exact-SHA preview deployment, then have an independent reviewer exercise the deployed Telegram Mini App, validate API routing and owner isolation, and verify PostgreSQL read-after-write/reload. Only after that should the candidate be accepted and FD-UI-03 enter scope.


## Production verification addendum — 2026-11-30

### Deployment and runtime are separate gates

The Vercel team is on the Hobby plan. The combined status for PR #456 is `failure` and links to the build-rate-limit upgrade page. An exact-SHA search for candidate `a93bdc3b41d4a822665d79323827feaf40294159` returned no deployment.

The linked deployment `dpl_AwBN7dKjJsufQCAbXPX44Yu5rt2x` is `READY`; `target: null` represents the default Preview environment, not a missing-target error. Its Git SHA is `7d6d18dcac838b3ce3c1409be79c967777e4a98a`, not the PR #456 candidate. Main has a separate `READY` Production deployment `dpl_6CTeBL77HPa3ULkGR1xxDGnGf75j` for SHA `467cccf51ccf97283c4005defce397014eb06de5`; it does not contain candidate #456. `READY` describes deployment state, not API health.

Aggregated Vercel runtime errors show two `Application exited with code 1` events on `/container` (latest `2026-11-30T16:41:31Z`, last deployment `dpl_AwBN7dKjJsufQCAbXPX44Yu5rt2x`) and one `Task timed out after 300 seconds` event (latest `2026-11-29T19:53:52Z`, last deployment `dpl_6CTeBL77HPa3ULkGR1xxDGnGf75j`). The requested 24-hour log retrieval was unavailable under Hobby retention; the aggregated clusters remain real, while the root cause remains unknown. No production container health claim is made.

### Production PostgreSQL snapshot (read-only)

| Table | Rows |
|---|---:|
| `fd.campaigns` | 1 |
| `fd.teams` | 4 |
| `fd.players` | 76 |
| `fd.season_fixtures` | 12 |
| `fd.player_training_plans` | 0 |
| `fd.player_training_log` | 0 |

No production writes or migrations were performed. Zero plan/log rows mean no training state is currently stored in those tables; this is not evidence that a production training write failed because no such write was attempted. The successful browser E2E writes were against disposable CI PostgreSQL.

### Supabase RLS advisory, qualified by ACL verification

Supabase flags `public.profile_backfill_claim_cursor` because RLS is disabled. The migration `20261107091847_20261107080000_fair_profile_backfill_job_claims.sql` explicitly revokes table grants from `PUBLIC`, `anon`, `authenticated` and `service_role`. Read-only production ACL checks confirmed that `anon`, `authenticated` and `service_role` have no direct SELECT/INSERT/UPDATE/DELETE privileges. The `SECURITY DEFINER` function `public.claim_profile_backfill_jobs(integer,integer)` is owned by `postgres`; its live EXECUTE grants are limited to `postgres` and `service_role`.

Thus the Supabase warning must be recorded, but current evidence does **not** show anonymous/authenticated direct table exposure. Treat this as a P2 defense-in-depth item, not a confirmed public data leak. The advisor's suggested command is:

```sql
ALTER TABLE "public"."profile_backfill_claim_cursor" ENABLE ROW LEVEL SECURITY;
```

This SQL was **not run**. RLS without a deliberate policy/owner design can change worker behavior. Do not apply it blindly; review the service-only execution path and decide the policy before production DDL.

### Duplicate PR cleanup

PR #451 was closed without deleting its branch after an exact comparison showed its head was 0 commits ahead and 1 behind `main`, with no changed files. PR #453 had already been closed and not merged. PR #456 remains the single canonical FD-UI-01/02 acceptance candidate.


### Shared Vercel Hobby capacity incident — cross-repository root cause

A team-wide Vercel deployment query for 2026-11-30 14:30–16:30 UTC returned 52 records: 49 for `sherlock-game`, two for `universal-service-hub`, and one for `sherlock-scholes`. The busiest rolling 60-minute window contained 50 records from 14:34:56 to 15:22:47 UTC. The 49 `sherlock-game` records were 49 distinct SHAs on `feat/fd-cloud-backend-rebased`; overall statuses were 16 READY, 35 CANCELED and one ERROR. These are deployment-record counts, not a claim that every cancellation consumed a build slot.

The branch belongs to the separate repository `Aloews/Sherlock`, Draft PR #22, which is 98 commits ahead of `main`. GitHub returned 166 workflow runs for that branch. PR #22's own Vercel status explicitly reports `build-rate-limit`. Vercel's official Hobby limit is 32 built deployments per 3,600 seconds with one concurrent build ([official limits](https://vercel.com/docs/limits)); Git pushes and pull requests on connected repositories trigger Preview deployments ([deployment environments](https://vercel.com/docs/deployments/environments)). The evidence establishes a shared capacity incident associated with the rapid PR #22 updates, while per-canceled-record build accounting remains unavailable.

A later query for the hour beginning 2026-11-30 17:31 UTC returned only seven `sherlock-scholes` records and no new `sherlock-game` deployments. The burst had stopped by that check. A review comment was added to PR #22 requiring the branch to remain Draft and changes to be pushed as coherent checkpoints; its implementation and branch were preserved.

Do not use Ignored Build Step as a quota workaround: Vercel documents that canceled builds initiated by that mechanism still count toward deployment quotas and concurrent build slots ([project settings](https://vercel.com/docs/project-configuration/project-settings)).


### Exact-SHA Preview attempt and daily quota response

After the cross-repository burst had stopped, one controlled Preview creation was attempted for the unchanged candidate SHA `a93bdc3b41d4a822665d79323827feaf40294159` on branch `work/fd-ui-browser-acceptance-20261129`. Vercel rejected `POST /v13/deployments` before creating a deployment with HTTP `402 payment_required`, code `api-deployments-free-per-day`, message `Resource is limited - try again in 24 hours (more than 100)`, and `retryAfter=86400`. This is direct evidence that the Hobby daily deployment-creation quota is exhausted, in addition to the prior hourly `build-rate-limit` status.

Vercel's official Hobby plan documents 100 deployments created per day and 32 deployments built per 3,600 seconds ([limits](https://vercel.com/docs/limits)). No deployment was created by this request. No retry or alternate CLI path was attempted: the connected tools do not expose an authenticated Vercel CLI session, and a CLI deployment would still create a Vercel deployment subject to the same team quota. The candidate SHA and production environment remain unchanged.



### Current Production smoke and Preview environment-timing diagnosis — 2026-11-30 18:39 UTC

The production alias `https://sherlock-scholes.vercel.app` was fetched through the Vercel connector:
- `GET /health/live` → HTTP 200, `{"service":"football-dynasty","status":"ok"}`.
- `GET /health/ready` → HTTP 200, `{"database":"ok","status":"ready"}`.
- `GET /api/v1/campaigns` without Telegram initData → HTTP 401, `telegram_auth_required` (expected auth rejection, not an authenticated user-flow test).

The old Preview deployment `dpl_AwBN7dKjJsufQCAbXPX44Yu5rt2x` (SHA `7d6d18dcac838b3ce3c1409be79c967777e4a98a`) returned HTTP 500 `FUNCTION_INVOCATION_FAILED` from `/health/ready`; its runtime log at `2026-11-30T18:39:13.379Z` says `Application exited with code 1`. The deployment was created at `2026-11-30T16:33:31.796Z`. The branch-specific Preview `FD_DATABASE_URL` variable for `work/fd-ui-browser-acceptance-20261129` was created at `2026-11-30T16:35:22.041Z`, 110.245 seconds later. `POSTGRES_URL` and `POSTGRES_URL_NON_POOLING` are Production-only; `FD_ALLOWED_ORIGIN` already existed for Preview.

Rust `Config::from_env()` resolves the database URL from `FD_DATABASE_URL`, `POSTGRES_URL`, or `POSTGRES_URL_NON_POOLING` and returns an error if none is present. Vercel's official documentation confirms environment-variable changes do not apply retroactively to prior deployments; only new deployments receive the updated values ([environment-variable docs](https://vercel.com/docs/environment-variables), [managing variables](https://vercel.com/docs/environment-variables/managing-environment-variables)). The timestamps, scope inventory, Rust configuration, and exit log strongly indicate the old Preview started before its DB URL was available. This is a high-confidence configuration diagnosis, not a recovered application stack trace. Validate it through one new candidate Preview after the daily quota reset.

No production DB write, migration, environment secret read, or Production redeployment was performed. Secret values were not decrypted.
