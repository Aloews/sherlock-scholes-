# Sherlock Scholes

Sherlock Scholes is a Telegram Mini App for football gaming, discovery, and analysis. Its product includes the multiplayer Football Alias game and Football Dynasty, a fictional football-club and family-dynasty management simulation.

## Product areas

- **Football Alias:** create and join rooms, form teams, explain football-player cards, play timed rounds, and track results.
- **Football Dynasty:** create a persistent fictional campaign, manage a squad and lineup, train players, progress the in-game calendar, respond to world events, play fixtures, and continue a family dynasty through succession.
- **Football data and discovery:** player cards and profiles, clubs and squads, matches and competitions, statistics, ratings, and forecasts. Real-world football data remains separate from the fictional Football Dynasty world.
- **Operations:** controlled collection pipelines, admin tools, and project observability.

## Architecture

- **Client:** React, Vite, TypeScript, Telegram Mini App integration.
- **Existing platform services:** Supabase Postgres, PostgREST/RPC, Edge Functions, and scheduled collection workflows.
- **Football Dynasty backend:** Rust, Axum, SQLx, and a private PostgreSQL `fd` schema with owner-scoped access.
- **Hosting:** Vercel serves the Mini App and routes Football Dynasty API and health requests to its container service.

## Start here

- [Current project execution map](docs/MAP.md) — authoritative dated status, architecture, workstreams, evidence, and blockers.
- [Project completion control](docs/PROJECT_COMPLETION_CONTROL.md) — scope lock, evidence rules, quality gates, and release acceptance.
- [Development reliability audit](docs/DEVELOPMENT_RELIABILITY_AUDIT_2026-11-30.md) — current root-cause findings and corrective actions.
- [Football Dynasty API](services/football-dynasty/README.md) — local service setup, configuration, routes, database roles, and lifecycle.
- [Testing guide](TESTING.md) — project test commands and conventions.
- [Engineering constitution](docs/ENGINEERING_CONSTITUTION.md) — repository-wide engineering standards.

## Release status

A screen, passing unit test, green CI run, or READY Vercel deployment is not by itself proof that a user journey is complete. Release claims must identify the exact Git SHA and distinguish CI, disposable-database integration, deployed runtime, production persistence, and authenticated user-flow evidence. See the current status section at the top of [docs/MAP.md](docs/MAP.md).

Historical counts and dated workstream notes in the map are retained as history; they must not be copied forward as current production metrics.
