# Custom domain

The client owns `networthmatrimony.com`. This page is the switch from Render's
hostnames to that domain, in the order that keeps the site up throughout.

Nothing in the repository points at the domain yet. That is deliberate: the
addresses change in one commit, after the records answer. Until then every URL
keeps working on Render's own hostname, so there is no window where the site or
a build calls a name that does not exist.

## Which name will serve what

| Name                      | Service                      | Blueprint entry      |
| ------------------------- | ---------------------------- | -------------------- |
| networthmatrimony.com     | Website and member app       | `networth-matrimony` |
| www.networthmatrimony.com | The same service, same pages | `networth-matrimony` |
| api.networthmatrimony.com | NestJS API                   | `matrimony-api-2bmy` |

The admin console keeps its Render name. It is used by staff only, and moving it
would need its own origin in `API_CORS_ORIGINS` for no gain.

Email is not part of this switch: `noreply@` and `founder@networthmatrimony.com`
are already the sending and reply addresses, and their DNS records live with the
mail provider. Do not replace those records.

## Step 1: add the names in Render

For each service, open **Settings → Custom Domains → Add Custom Domain**.

- `networth-matrimony`: add `networthmatrimony.com` and
  `www.networthmatrimony.com`.
- `matrimony-api-2bmy`: add `api.networthmatrimony.com`.

Render shows the DNS value to use for each name, and the name stays in
"Certificate pending" until that record exists and answers.

## Step 2: add the DNS records

The domain's nameservers are Hostinger's (`athena.dns-parking.com`,
`apollo.dns-parking.com`), so the zone is edited in **hPanel → Domains → DNS /
Nameservers → DNS records**. A new domain there starts on a parking page: the
root has an **A record to `2.57.91.91`** and `www` is a **CNAME to the root**.
That parking record must go, or every name keeps resolving to the parking page.

Replace the records with:

- the root, `networthmatrimony.com`: an **A record to `216.24.57.1`**, Render's
  load balancer, or an **ALIAS** record to
  `networth-matrimony.onrender.com` if the provider offers one. Delete the
  parking A record `2.57.91.91` first. A short TTL, one minute if the provider
  allows it, is what makes verification and the certificates quick.
- `www`: a **CNAME to `networth-matrimony.onrender.com`**. Point it at the
  service, not at the root: a `www` that CNAMEs to the root inherits whatever
  the root holds, and while the root holds a parking address Render answers
  **"We weren't able to verify www.networthmatrimony.com"**.
- `api`: a **CNAME to `matrimony-api-2bmy.onrender.com`**.

A plain CNAME is not allowed at a root name by the DNS standard, which is why
the root needs an A record or an ALIAS. If the provider offers neither, serve
only `www` and redirect the root.

Do not delete the existing mail records: MX, SPF, DKIM and DMARC on the root
belong to email and are unrelated to these three names. On this domain the MX
records are `mx1.hostinger.com` and `mx2.hostinger.com`.

No CAA record exists on the domain, and no AAAA record exists on any name, so
neither can block the certificate. Render serves IPv4 only, so an AAAA record
added later would interfere; delete it. A CAA record added later must list the
certificate authority Render uses, or issuance fails for every name.

## Step 3: wait for the certificate

Render issues a certificate per name after the record resolves, then the name
shows as active. Check with:

```bash
nslookup -type=A networthmatrimony.com 8.8.8.8
nslookup -type=CNAME www.networthmatrimony.com 8.8.8.8
nslookup -type=CNAME api.networthmatrimony.com 8.8.8.8
curl -sS -o /dev/null -w "%{http_code}\n" https://api.networthmatrimony.com/api/v1/health/live
```

A `www` that answers `canonical name = networthmatrimony.com` is still the
parking setup. It has to answer `networth-matrimony.onrender.com`. An A record
of `2.57.91.91` is Hostinger's parking page, not Render.

## Step 4: switch the repository in one commit

Only when all three names answer. That commit is small and has no fallback to
undo later:

- `render.yaml`: add `domains:` to the API and website services, and change
  `ADMIN_API_BASE_URL`, `API_ORIGIN`, `S3_CORS_ORIGINS` and the mobile note.
- `apps/mobile/app.json`, `.github/workflows/ci.yml`,
  `.github/workflows/android-build.yml`, `.github/workflows/health-alert.yml`:
  the API base URL and the alert URL.
- `landing/server.js` and `scripts/smoke-api.mjs`: the default API origin.
- `apps/api/src/config/env.ts`: the `S3_CORS_ORIGINS` default.
- The URLs quoted in `docs/ops/alerting.md`, `docs/ops/identity-verification.md`
  and `docs/ops/play-console-listing.md`.

Keep `S3_CORS_ORIGINS` on the old hostname for one more deploy if the website is
still reachable there, because a browser that loaded the app before the switch
still uploads from that origin.

Render keeps the `onrender.com` name as an alias for every service, so the old
addresses keep working after the switch. Retire them only when nothing reads
them.

## When something is wrong

- **"We weren't able to verify www."** See Step 2: `www` is a CNAME to the root,
  or the root still holds the parking A record. Fix the root first, then `www`,
  then press verify again. Render retries on its own but does not watch for the
  change.
- **`curl` says `Could not resolve host`.** The record is missing or still
  propagating. Nothing needs to change in the repository; the old addresses
  still work.
- **`curl` says the certificate does not match.** Render has not issued the
  certificate for that name yet. Check the domain's status on the service page.
- **The site loads but `/api` answers 502 after the switch.** The proxy could not
  reach the API on its new name. Its log line names the reason, which is the
  quickest way to tell a DNS fault from a sleeping API.
