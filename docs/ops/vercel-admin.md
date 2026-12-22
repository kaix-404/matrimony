# Admin console on Vercel

The console is a Next.js app. It holds no data and reaches the API by
`ADMIN_API_BASE_URL`. It runs on Vercel while the API stays on Render.

`apps/admin/vercel.json` sets the monorepo install and build commands. Vercel
runs them from `apps/admin`, so `cd ../..` returns to the repository root,
builds `@matrimony/shared` first, then builds the console.

## First deploy

1. In Vercel, **Add New → Project** and import the repository.
2. Set **Root Directory** to `apps/admin`. Keep **Include source files outside
   of the Root Directory in the Build Step** enabled.
3. Leave the framework on Next.js. The commands come from `vercel.json`.
4. Add `ADMIN_API_BASE_URL` = `https://matrimony-api-2bmy.onrender.com/api/v1`
   for Production, Preview, and Development.
5. Deploy. The name is `matrimony-admin-nine.vercel.app`.
6. Check:
   - `https://matrimony-admin-nine.vercel.app/login` shows the form.
   - `https://matrimony-admin-nine.vercel.app/healthz` answers 200 with
     `"api":"ok"`.
   - Sign in and open one list page.

## Custom domain

Done on 22 December 2026. `admin.networthmatrimony.com` is added to the Vercel
project `matrimony-admin` and answers through it:

- hPanel `admin` CNAME → `11aa0efcfc7331e.vercel-dns-017.com`.

Checked on 22 December 2026 after the certificate was issued:

- `/healthz` answers 200 with `"ok":true`, `"api":"ok"` and
  `"upstream_status":200`;
- `/login` answers 200 with the sign-in form (`email` and `password` fields);
- `/` answers 307 to `https://admin.networthmatrimony.com/login`;
- the certificate covers `admin.networthmatrimony.com`.

The Render admin service `matrimony-admin-o9o2` was removed on 22 December 2026
after these checks passed. Keep `https://matrimony-admin-o9o2.onrender.com` in
`API_CORS_ORIGINS` for one more deploy for browsers that loaded the console from
the old address, then drop it. See `docs/ops/custom-domain.md` for the DNS
records and how to change them.

## Notes

- `/healthz` answers 503 with `"api":"unreachable"` until
  `ADMIN_API_BASE_URL` is set and the project is redeployed. A running
  deployment does not pick up a new variable. Without the variable, the
  console calls `http://localhost:4000/api/v1`, which fails at once, so
  `api_ms` is only a few milliseconds.
- Vercel does not call `/healthz` on its own. The route still works for manual
  checks and external monitors.
- Preview deployments use the same `ADMIN_API_BASE_URL` unless a preview value
  is set. They point at the live API, so a preview signs in with real
  credentials.
