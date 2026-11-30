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

**Correction applied:** the completion policy now requires checking Vercel deployment state, environment target, and exact Git SHA. A different SHA, canceled deployment, missing target, or mere green status is not accepted as runtime proof.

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

**Candidate deployment and live runtime:** NOT VERIFIED. The available Vercel deployment is for a different SHA. Main's Production deployment is healthy at the older main SHA, but does not contain this candidate.

**Production persistence and Telegram smoke:** NOT VERIFIED in this audit. No production writes or migrations were performed.

**Next action:** keep FD-UI-01/02 as the only active product objective. Resolve the exact-SHA preview deployment, then have an independent reviewer exercise the deployed Telegram Mini App, validate API routing and owner isolation, and verify PostgreSQL read-after-write/reload. Only after that should the candidate be accepted and FD-UI-03 enter scope.
