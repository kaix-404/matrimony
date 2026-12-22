# Website on Vercel

The website is the landing page, the member app (the Expo web build) at `/app`,
the public legal pages, the site's `/api` proxy and `/healthz`. It can run on
Vercel while the API stays on Render.

The API keeps its Render address: `https://matrimony-api-2bmy.onrender.com`.
The member app in a browser calls `/api/v1/...` on its own origin, so the API
needs no new CORS entry for the site.

## What is in the repository

- `vercel.json` at the repository root holds the whole configuration:
  - `framework: null` selects Other.
  - `installCommand` installs only `@matrimony/shared` and `@matrimony/mobile`.
  - `buildCommand` builds shared, runs `expo export --platform web`, then
    `scripts/build-vercel-site.mjs`.
  - `outputDirectory` is `dist`.
  - `rewrites` map the public paths onto files in `dist`, send `/api/v1/...`
    to the API on Render, and map `/health` and `/healthz` to `/healthz.json`.
- `scripts/build-vercel-site.mjs` copies `landing/*.html` to `dist/` and
  `apps/mobile/dist` to `dist/app/`. It fails the build when the export, a
  landing page or a bundle the entrypoint names is missing, then writes
  `dist/healthz.json`.
- `/healthz` has no function. It is a static JSON file the build script writes
  after its checks pass, with the same `status`, `ok`, `landing`,
  `delete_account`, `privacy`, `terms`, `app` and `app_assets_checked` fields as
  the Render server. Vercel serves one immutable build output, so a deploy that
  reaches the CDN holds every file it promises; a missing file is a failed
  build, not a 503. It does not call the API. A wrong rewrite is caught by the
  deploy checks below, not by `/healthz`.
- Vercel serves a file that exists before it applies a rewrite, so
  `/app/_expo/...` and `/app/assets/...` are served as files, and only
  client-side routes such as `/app/auth` fall back to `/app/index.html`.
- Rewrites to external origins last 120 seconds before they are cut off. A free
  API takes about a minute to wake, so the proxy outlasts a cold start. New
  Vercel projects cache external rewrite responses by upstream `Cache-Control`
  by default; `vercel.json` sets `x-vercel-enable-rewrite-caching: 0` on
  `/api/v1/:path*` so API answers are never cached by the CDN.

## First deploy

1. In Vercel, **Add New → Project** and import the repository.
2. Leave **Root Directory** at the repository root. Keep the framework on
   **Other** (the file sets it), and leave the commands empty: `vercel.json`
   sets both.
3. Set no `EXPO_PUBLIC_API_BASE_URL` for this project. When it is unset, the
   browser build calls `/api/v1` on its own origin; when it is set, the build
   calls that origin directly and the proxy is bypassed.
4. Deploy. Vercel gives the project a name, for example
   `<project>.vercel.app`.
5. Check on that URL:
   - `/` shows the landing page.
   - `/privacy`, `/terms` and `/delete-account` show their own pages.
   - `/app/auth` loads the member app, and a refresh on it still loads it.
   - `/healthz` answers 200 with `"ok":true`, `"app":"ok"` and
     `"app_assets_checked"` of at least 1.
   - `/api/v1/health/live` answers 200 with `{"status":"ok"}`. A sleeping free
     API can take about a minute on the first request; retry once before
     calling it a fault.
   - Sign in and open a few screens, then upload one photo: the web upload sends
     the file through `/api/v1` and through Vercel's proxy.

## Custom domain

Do not change DNS until the checks above pass. Render still answers on
`networthmatrimony.com` and `www.networthmatrimony.com` until then.

1. In the Vercel project, **Settings → Domains → Add** `networthmatrimony.com`
   and `www.networthmatrimony.com`. Vercel shows the records to create.
2. In hPanel, change only the website records:
   - the root `networthmatrimony.com`: the A record from Render's `216.24.57.1`
     to the A record Vercel shows (usually `76.76.21.21`);
   - `www`: the CNAME from `networth-matrimony.onrender.com` to the target
     Vercel shows (usually `cname.vercel-dns.com`).
     Do not change MX, SPF, DKIM, DMARC or any `mail.` record: they belong to
     email. Do not add an AAAA record.
3. Wait for the certificate, then check both names:
   - `https://networthmatrimony.com/` and `https://www.networthmatrimony.com/`
     show the landing page;
   - `/app/auth` loads the member app;
   - `/healthz` answers 200 with `"ok":true`;
   - `/api/v1/health/live` answers 200 with `{"status":"ok"}`.
4. Keep the Render website service for one more deploy. After the domain works
   on Vercel, remove `networth-matrimony` from `render.yaml`, update
   `docs/ops/custom-domain.md`, and retire `landing/server.js`,
   `scripts/test-landing-server.mjs` and the `test:landing` script together with
   the Render service.

## Notes

- `/healthz` on Vercel reports the state of the build, not a live probe: it
  answers 200 while the deployment serves its files and cannot answer 503 from
  a runtime fault. Render's `/healthz` still checks disk at runtime and retires
  with the Render service.
- An unknown path now answers 404. The Render server answered the landing page
  for every path that was not `/app` or `/api`; no page links to such a path.
- The Render proxy replayed one request when its pooled connection to a
  sleeping API was stale. Vercel's proxy has no such replay. If the first
  request after the free API sleeps fails, the app's own retry is what recovers
  it; a failure repeats only when the API is really down.
- The API's own `/health` checks and webhooks do not change: they call
  `matrimony-api-2bmy.onrender.com` directly.
