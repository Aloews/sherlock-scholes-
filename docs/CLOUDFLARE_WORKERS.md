# Cloudflare Workers deployment

This repository is a Vite React single-page application. It is deployed as a
Workers Static Assets application, not as a Pages project and not as a
Node.js server.

## Workers Builds settings

Configure the Worker connected to `Aloews/sherlock-scholes-`:

| Setting | Value |
| --- | --- |
| Worker name | `sherlock-scholes-stage` |
| Production branch | `main` |
| Root directory | `/` (repository root) |
| Build command | `npm run build` |
| Production deploy command | `npm run deploy:cloudflare` |
| Preview command | `npx wrangler preview` or `npm run preview:cloudflare` |
| Preview builds | May remain enabled for this stage Worker |

The Worker name must exactly match `name` in `wrangler.jsonc`.

Cloudflare uses the production deploy command for commits on `main`. For
non-production branches (including this PR), it uses the separate Preview
command. The Preview command must invoke Wrangler 4.135.0 or later. The `prebuild`
npm lifecycle script detects Cloudflare's `WORKERS_CI=1` flag, installs
Wrangler 4.173.0 in an isolated ignored directory, and exposes that exact CLI
through the project-local `node_modules/.bin/wrangler`. Therefore Cloudflare's
default `npx wrangler preview` command resolves to the supported project-local
version. The explicit `npm run preview:cloudflare` script is also available.
Do not replace Preview with `wrangler deploy`, because that would publish a
non-main branch to production. Cloudflare documents this two-command behavior
in its Workers Builds configuration guide:
https://developers.cloudflare.com/workers/ci-cd/builds/configuration/

Wrangler uploads `dist/` as static assets and applies SPA fallback routing.
The Worker script proxies only `/api/v1/*` and `/health/*`; all other paths
are served from the Vite assets binding.

## Public frontend environment

Vite reads `.env.production` during `npm run build`. This file contains
only:

- `VITE_SUPABASE_URL`: the public URL of the current Supabase project.
- `VITE_SUPABASE_ANON_KEY`: the legacy public anon key.

The anon key is intentionally shipped in the browser bundle. Supabase RLS and
server-side authorization are the security boundary. Never place
`service_role`, `SUPABASE_SECRET_KEY`, database passwords, bot tokens, or
other privileged credentials in `.env.production` or any `VITE_*` value.

This source-controlled public config removes a dependency on Cloudflare Build
variables. In Cloudflare build logs, `Build variables: None` is therefore
expected and does not leave the Vite bundle without Supabase configuration.
The settings under Worker `Variables & Secrets` are runtime values and are
not a substitute for Vite build-time variables.

The CI workflow runs the build with `WORKERS_CI=1`, verifies the same isolated
Wrangler installation used by Cloudflare, runs the Preview CLI help command,
and runs a non-publishing deploy dry-run. It also runs
`scripts/check-cloudflare-build-env.mjs` after the build.
It checks that the bundle contains the intended public URL and anon key, and
that the key has the expected `anon` role and project reference. It never
prints the key.

Do not enable previews against production data unless that is intentional.
The current Worker API proxy will return HTTP 503 for `/api/v1/*` and
`/health/*` until the Oracle Rust API is deployed and `FD_API_ORIGIN` is
configured. This is deliberate; it avoids returning SPA HTML with HTTP 200
for a missing API.

## Runtime variable

After the Rust API is deployed on Oracle, set the Worker's runtime variable:

- `FD_API_ORIGIN`: the HTTPS origin of the Rust API, without a path,
  query, credentials, or trailing route.

The browser uses same-origin `/api/v1/*` requests by default. The Worker
preserves the Telegram `x-tg-init-data` and `idempotency-key` headers while
proxying to the Rust API. HTTPS is required for the upstream API origin.

## Local verification

```bash
npm ci
npm run build
node scripts/check-cloudflare-build-env.mjs
npm test -- --run
```
