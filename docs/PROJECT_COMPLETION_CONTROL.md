# Project Completion Control

Status: active operating standard, initial rollout.
Owner: repository maintainer.
Scope: all Aloews product repositories; this repository is the first integration target.
Last inventory review: 2026-11-30. Runtime and CI evidence must be refreshed before any status is promoted.

## Mission

Optimize for accepted, usable releases rather than activity, commits, agent reports, or feature count. Keep one primary delivery objective active. Preserve unfinished work and make blockers actionable.

## Non-negotiable rules

1. **Reality before planning.** Inspect the current repository, default branch, latest commit, open PRs, CI, deployment, runtime, API, and persistence evidence before selecting work.
2. **One active objective.** One project owns the primary execution slot. Other projects may receive emergency security or data-loss fixes only. Parallel agents may work on independent subtasks of that objective, not unrelated features.
3. **Scope lock.** No new features, redesigns, rewrites, provider swaps, or repository creation while the active objective is open, unless required by a verified blocker or a security/data-integrity emergency. Put ideas in the future backlog.
4. **Small vertical slices.** Deliver end-to-end paths: UI/client -> API -> domain -> persistence -> reload/recovery -> observable user result.
5. **Evidence, not assertions.** A plan, commit, PR, green badge, mock, screenshot, or agent statement is not acceptance evidence by itself.
6. **Regression-first fixes.** Reproduce the defect, add a failing regression test, fix it, and rerun the test plus relevant neighboring checks. Never weaken a quality gate to hide a failure.
7. **Independent acceptance.** The implementer cannot be the sole approver of their own work. An independent QA/auditor checks the exact candidate SHA and real user flow.
8. **Checkpoint before risk.** Preserve branch, SHA, diff, test output, migrations, deployment identifiers, blockers, and next action before rebases, destructive operations, or context handoffs.
9. **No silent external dependency.** Missing permissions, secrets, paid quota, unavailable third-party services, and human decisions become explicit external blockers. Never invent access or claim a workaround succeeded.
10. **No false completion.** If evidence is absent, mark it UNKNOWN / NOT VERIFIED, not PASS.

## Priority model

- **P0 — critical:** security exposure, data loss/corruption, production outage, or a blocker that makes further work unsafe.
- **P1 — release blocker:** the primary user journey fails; required API/domain/persistence integration is absent; data cannot be recovered; candidate cannot be deployed.
- **P2 — quality:** usability, performance, accessibility, non-critical defects, maintainability, and hardening not required to complete the current journey.
- **P3 — future:** optional features, experiments, new projects, speculative rewrites, and polish outside the current acceptance contract.

Execution order: P0 -> P1 -> P2 -> P3. P2/P3 cannot displace the active P0/P1 objective. A verified P0 in another production system may preempt it.

## Blocker record

Every open blocker must contain:
- stable ID and severity (P0-P3);
- affected project, user journey, exact branch/SHA/environment;
- reproducible symptom and observed evidence;
- root cause (or explicit "unknown — investigation required");
- owner/agent role;
- smallest corrective action;
- validation command or real-world acceptance procedure;
- dependency classification: internal / external;
- next checkpoint and current state.

Blocker lifecycle: OPEN -> REPRODUCED -> FIX_IN_PROGRESS -> VERIFYING -> CLOSED.
If a fix fails, return to OPEN with new evidence. BLOCKED_EXTERNAL requires the exact missing permission, credential, quota, vendor response, or human decision; do not disguise it as completed work.

## Work-in-progress limits

- One primary project objective at a time.
- One active implementation task per worktree.
- Parallel work only for non-overlapping files/contracts with explicit integration ownership.
- At most one integration/release candidate per project.
- Do not start a second vertical slice until the first is accepted or formally blocked by an external dependency with a documented safe stopping point.
- Do not create a replacement PR for an existing objective. Extend the canonical candidate or close/supersede it explicitly after preserving its useful changes.
- Avoid stacked PRs for release-critical work. A candidate intended for main must target main, or its dependency chain and merge order must be explicit and tested.

## Agent responsibilities

- **Planner/Architect:** inspect reality, define one measurable outcome, dependencies, scope, and acceptance tests.
- **Implementer:** make the smallest coherent change in an isolated branch/worktree; preserve unrelated changes.
- **Adversarial QA:** independently exercise positive, negative, retry, duplicate-submit, stale-data, authorization, and recovery paths relevant to the change.
- **Fix owner:** resolve reproduced defects without disabling gates.
- **Release auditor:** verify the exact candidate SHA, CI run/job logs, runtime, deployed URL, API behavior, database writes/reads, and user flow. Reject unsupported claims.

Agent handoff must include repository, branch, base SHA, candidate SHA, changed paths, commands/results, known failures, and next action. Do not hand off only a narrative summary. Delegate read-only reviews or non-overlapping tasks; one accountable owner integrates the result.

## Quality gates

A release candidate must pass all applicable gates:

1. **Reality audit:** repository and environment identified; exact SHA known; current branch and uncommitted changes understood.
2. **Build/static checks:** formatter, linter, type checker, compiler, and build pass where applicable.
3. **Domain/API integration:** real router/handlers and domain rules tested; no fake adapter standing in for production behavior.
4. **Persistence:** write, read-back, transaction/ownership constraints, duplicate/retry behavior, and reload/restart persistence verified against the intended database.
5. **User journey:** real browser/client uses the real API and completes the defined journey; no dead-end controls or mock-only results.
6. **Adversarial QA:** negative and boundary cases pass; no unresolved critical/high defects in the release scope.
7. **CI:** all required checks pass on the exact candidate SHA; record run IDs and job details.
8. **Deployment/runtime:** deployed artifact is tied to the candidate SHA; health and functional smoke checks pass against the actual environment.
9. **Recovery/rollback:** recovery path is understood and tested where data or deployment risk warrants it.
10. **Evidence bundle:** commands, logs, SHA, run IDs, deployment ID/URL, API observations, and persistence observations are recorded.

A gate may be marked NOT APPLICABLE only with a written reason. Missing evidence is NOT VERIFIED, never PASS.

### Evidence identity and freshness

- Treat the candidate SHA as the immutable identity of an acceptance attempt. A later commit invalidates all checks that did not run against that later SHA; do not carry green results forward from a parent or sibling commit.
- Record each check by workflow name, run ID, conclusion, and exact SHA. Record skipped jobs separately; skipped is NOT VERIFIED, not PASS.
- Separate at least four evidence layers: code/CI, disposable-database integration, deployed Preview/production runtime, and production persistence. Passing one layer does not imply another.
- A Git provider status check is not deployment evidence. For Vercel, inspect the deployment record and verify that its Git commit SHA equals the candidate SHA and its state is READY. Vercel's API uses `target: production` for Production and `target: null` for the default Preview environment; `null` alone is not a missing-target failure. A READY deployment for a different SHA or a canceled deployment does not satisfy the candidate deployment gate.
- Do not infer production readiness from a preview build, a schema migration, a local smoke test, or a successful CI database fixture. State the environment and identity provider used by each test.
- When a build quota or deployment provider blocks the candidate, record it as an external blocker with the provider's observed response. Treat quotas as shared across projects in the same Vercel team: inspect team-wide deployments to identify the project/branch causing churn before retrying. For Hobby, account separately for 32 deployments built per 3,600 seconds, 100 deployments created per day, and one concurrent build; a 402 `api-deployments-free-per-day` response with `retryAfter` is a hard stop, not a retry loop. Do not spend deployment capacity on every commit: batch a reviewed release candidate and deploy once the code gates are stable. Do not assume ignored/canceled builds are free; inspect the provider's quota semantics.

## Definition of project completion

A project is complete only when:
- its declared minimum product outcome is delivered;
- all required user journeys are executable end-to-end;
- persistence and recovery work where the product stores state;
- no P0/P1 blockers remain in the declared release scope;
- exact-SHA CI and independent QA pass;
- production/staging deployment and runtime smoke tests pass, or the project is explicitly a non-deployed deliverable with a different agreed acceptance target;
- operational instructions, known limitations, and rollback/recovery notes are current;
- the maintainer can inspect the evidence and accept the result.

Do not use percentage-complete estimates unless backed by a finite checklist with each item independently evidenced.

## Distraction filter

A new request enters active scope only if it:
1. fixes P0/P1 in the active objective;
2. is necessary to satisfy a declared acceptance criterion; or
3. is a security/data-loss emergency.

Otherwise record it in the future backlog with rationale and revisit only after current acceptance. Do not silently discard the idea.

## Project status vocabulary

- DISCOVERY: reality audit incomplete.
- READY: objective and acceptance criteria are defined; no unresolved prerequisite.
- ACTIVE: implementation is underway.
- VERIFYING: implementation is frozen; candidate is undergoing independent acceptance.
- BLOCKED_EXTERNAL: cannot proceed without a specifically identified external action.
- RELEASED: all applicable completion gates passed with evidence.
- PAUSED: deliberately deprioritized; checkpoint and restart condition recorded.

Never use "almost done", "90%", or "working" without a linked evidence bundle.

## Required project control record

Maintain one record per project with: id, repository, default_branch, production_url, status, priority, objective, active_task, blockers, next_action, candidate_sha, ci_evidence, runtime_evidence, persistence_evidence, acceptance_evidence, and last_audited_at.

The machine-readable initial registry is docs/project-control.yml. Unknown values must remain null or NOT_VERIFIED until inspected.

## Reporting

Send a user-facing report only for a meaningful state change: accepted release, closed major blocker, newly discovered critical issue, external blocker requiring the maintainer, or material production incident. Keep it to status/verdict, verified evidence, remaining blockers, and next action.

Do not send progress narration or claim that autonomous execution continues between turns unless a real scheduled/worker system has been configured and confirmed.
