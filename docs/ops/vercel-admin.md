# Admin console on Vercel

The console is a Next.js app. It holds no data and reaches the API by
`ADMIN_API_BASE_URL`. It can run on Vercel while the API and the website stay
on Render.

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

Do not change DNS until the Vercel deploy passes the checks above. Render still
answers on `admin.networthmatrimony.com` until then.

1. In the Vercel project, **Settings → Domains → Add** `admin.networthmatrimony.com`.
   Vercel shows the record to create.
2. In hPanel, change the `admin` CNAME from `matrimony-admin-o9o2.onrender.com`
   to the target Vercel shows (usually `cname.vercel-dns.com`).
3. Wait for the certificate, then check:
   `curl -sS -o /dev/null -w "%{http_code}\n" https://admin.networthmatrimony.com/login`
   and `/healthz` on the same name.
4. Keep `https://matrimony-admin-o9o2.onrender.com` in `API_CORS_ORIGINS` for
   one more deploy after the switch. Drop it when nothing loads from it.
5. Only after the domain works on Vercel, remove the `matrimony-admin-o9o2`
   service from `render.yaml` and the admin DNS note in
   `docs/ops/custom-domain.md`.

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
