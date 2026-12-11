# Cloudflare Workers deployment

This repository is a Vite React single-page application. It is deployed as a
Workers Static Assets application, not as a Pages project and not as a
Node.js server.

## Workers Builds settings

Configure the Worker connected to `Aloews/sherlock-scholes-`:

| Setting | Value |
| --- | --- |
| Worker name | `sherlock-scholes-stage` |
| Git branch | `main` |
| Root directory | `/` (repository root) |
| Build command | `npm run build` |
| Deploy command | `npm run deploy:cloudflare` |
| Preview builds | Keep disabled until a separate staging Supabase project is configured |

The Worker name must exactly match `name` in `wrangler.jsonc`. The current
Cloudflare staging Worker is named `sherlock-scholes-stage`; keep both names
synchronized if the Worker is renamed in the dashboard.

Wrangler uploads `dist/` as static assets and applies SPA fallback routing.
The Worker script proxies only `/api/v1/*` and `/health/*`; all other paths
are served from the Vite assets binding.

## Build-time variables

Set both under the Worker's production Build variables (not only under runtime Variables & Secrets):

- `VITE_SUPABASE_URL`: `https://konoavrduynecxblqfvq.supabase.co` for the currently connected production project.
- `VITE_SUPABASE_ANON_KEY`: the public legacy anon key used by the current
  frontend. This key is intentionally client-visible; RLS and server-side
  authorization remain the security boundary.

Do not set service-role keys, database passwords, bot tokens, or Supabase
secret keys as `VITE_*` variables.

Do not enable preview builds with production Supabase credentials. Configure a
separate staging Supabase project first, or leave previews disabled.

## Runtime variable

After the Rust API is deployed on Oracle, set the Worker's runtime variable:

- `FD_API_ORIGIN`: the HTTPS origin of the Rust API, for example
  `https://api.example.invalid`. Enter only the origin, without a path,
  query, credentials, or trailing route.

The Worker deliberately returns HTTP 503 for API routes until
`FD_API_ORIGIN` is configured. This prevents a missing API route from
silently returning the SPA's `index.html` with HTTP 200.

The repository pins Wrangler to `4.173.0` through the `deploy:cloudflare` npm script so the Cloudflare dashboard does not depend on an unpinned CLI release.

The browser uses same-origin `/api/v1/*` requests by default. The Worker
preserves the Telegram `x-tg-init-data` and `idempotency-key` headers while
proxying to the Rust API. HTTPS is required for the upstream API origin.

## Local verification

```bash
npm ci
npm test -- --run
npm run build
```

The Cloudflare Worker routing tests cover static SPA fallback, API proxying,
health routing, Telegram/idempotency header preservation, missing API
configuration, and rejection of non-HTTPS upstreams.
