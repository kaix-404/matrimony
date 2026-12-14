# Custom domain

The client owns `networthmatrimony.com`. This page records the switch from
Render's hostnames to that domain, and which name each service answers on now.

The switch is live (checked 14 December 2026). The website and the member app
answer on `networthmatrimony.com` and `www.networthmatrimony.com`. The admin
console answers on `admin.networthmatrimony.com`. The API has no name on this
domain: it answers on `matrimony-api-2bmy.onrender.com`, and the site proxy, the
mobile app and the CI checks use that address.

Render keeps every `onrender.com` name as an alias, so both sets of addresses
work. Steps 1 to 3 describe the setup, for a name added later.

## Which name serves what

| Name                            | Service                      | Blueprint entry        |
| ------------------------------- | ---------------------------- | ---------------------- |
| networthmatrimony.com           | Website and member app       | `networth-matrimony`   |
| www.networthmatrimony.com       | The same service, same pages | `networth-matrimony`   |
| admin.networthmatrimony.com     | Admin console                | `matrimony-admin-o9o2` |
| matrimony-api-2bmy.onrender.com | NestJS API                   | `matrimony-api-2bmy`   |

`api.networthmatrimony.com` was dropped on 14 December 2026 and is not in the
zone. Do not add it back without changing the site proxy, the app and the CI
checks in the same commit: while it does not resolve, the site's `/api` answers 502.

`API_CORS_ORIGINS` names both the console's new name and its Render name,
because a browser that has the console open from either one calls the API.

Email is not part of this switch: `noreply@` and `founder@networthmatrimony.com`
are already the sending and reply addresses, and their DNS records live with the
mail provider. Do not replace those records.

## Step 1: add the names in Render

For each service, open **Settings → Custom Domains → Add Custom Domain**.

- `networth-matrimony`: add `networthmatrimony.com` and
  `www.networthmatrimony.com`.
- `matrimony-admin-o9o2`: add `admin.networthmatrimony.com`.
- `matrimony-api-2bmy`: add nothing. The API keeps Render's name.

Render shows the DNS value to use for each name, and the name stays in
"Certificate pending" until that record exists and answers.

## Step 2: add the DNS records

The domain's nameservers are Hostinger's (`athena.dns-parking.com`,
`apollo.dns-parking.com`), so the zone is edited in **hPanel → Domains → DNS /
Nameservers → DNS records**. A new domain there starts on a parking page: the
root has an **A record to `2.57.91.91`** and `www` is a **CNAME to the root**.
That parking record must go, or every name keeps resolving to the parking page.

Do not change the nameservers. Hostinger gives each domain its own
`*.dns-parking.com` pair, and `athena` with `apollo` is this domain's pair, so
the zone above is the one hPanel edits. `ns1` and `ns2.dns-parking.com` are a
different domain's pair: they answer NXDOMAIN for this zone, and switching to
them would lose the records here, mail included.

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
- `admin`: a **CNAME to `matrimony-admin-o9o2.onrender.com`**. It points at the
  console's service, not at the API: the two services are separate, and a record
  to the wrong one gives a console that loads and an API that nobody can reach.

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
nslookup -type=CNAME admin.networthmatrimony.com 8.8.8.8
curl -sS -o /dev/null -w "%{http_code}\n" https://admin.networthmatrimony.com/
curl -sS -o /dev/null -w "%{http_code}\n" https://matrimony-api-2bmy.onrender.com/api/v1/health/live
```

A `www` that answers `canonical name = networthmatrimony.com` is still the
parking setup. It has to answer `networth-matrimony.onrender.com`. An A record
of `2.57.91.91` is Hostinger's parking page, not Render.

## Step 4: switch the repository in one commit

The switch was one commit on `domain-switch`, merged into `main` as `58bdb31`
after the three names answered. The list below is the checklist for any name
added later:

- `render.yaml`: add `domains:` to the website and console services, and change
  `ADMIN_API_BASE_URL`, `API_CORS_ORIGINS`, `API_ORIGIN`, `S3_CORS_ORIGINS` and
  the mobile note.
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

## Cutover day

This ran on 13 December 2026. The merge and the push are done; the two
dashboards are still open. Do the dashboard steps only after the deploy is live,
because both point at a name that works only then.

**Check the names.** Not the intent:

```bash
nslookup -type=A networthmatrimony.com 8.8.8.8
nslookup -type=CNAME www.networthmatrimony.com 8.8.8.8
nslookup -type=CNAME admin.networthmatrimony.com 8.8.8.8
curl -sS -o /dev/null -w "%{http_code}\n" https://admin.networthmatrimony.com/
curl -sS -o /dev/null -w "%{http_code}\n" https://matrimony-api-2bmy.onrender.com/api/v1/health/live
```

**Merge the switch.** Done: `ef72efa` was the commit on `domain-switch`, and
`58bdb31` is the merge on `main`.

```bash
git switch main
git pull --ff-only
git merge --ff-only domain-switch
```

If `--ff-only` refuses, `main` moved. Rebase the branch on `main` and merge
again. A rebase changes the commit sha, so use the new one in the next step.

**Bump the report, then push.** Two commits, the switch and the report. The
report must name the merge commit, not the merged branch commit:

```bash
npm run report:build -- --commit 58bdb31
git add docs/reports
git commit -m "Bump the status report to 58bdb31"
git push origin main
```

Done: the first bump named `ef72efa` and failed CI. `543dfc5` is the corrected
bump, and it is the current `main`.

**Check the live site.** Done on 13 December 2026: the site and `/app` answer
200, the site's `/api` proxy answers 200, `npm run smoke:api` passes all seven
checks, and `/health/ready` reports status `ok` on revision `543dfc5`.

**14 December 2026: the API name was dropped.** `api.networthmatrimony.com` left
the zone, and `admin.networthmatrimony.com` went to the console instead. The site
proxy (`API_ORIGIN`), `ADMIN_API_BASE_URL`, the app, the alert URL and
`smoke:api` now use `matrimony-api-2bmy.onrender.com`. Deploy the API, the
console and the website after this change: until the website deploys, its `/api`
still points at the dropped name and answers 502.

**Move the Cashfree webhook.** In the Secure ID dashboard, set the webhook to
`https://matrimony-api-2bmy.onrender.com/api/v1/verification/webhook`. Do it in
both dashboards: sandbox and production are separate, and a webhook left on the
sandbox secret fails on every callback. It names the Render address, because the
API has no name on the domain.

**Change the Play Console URL.** In the store listing, set the data-deletion
URL to `https://networthmatrimony.com/delete-account`.

## The mail records on this domain

Email is separate from the three web names above, but it sits in the same zone,
so record what it looks like (checked 12 December 2026 with Google DNS):

| Record                             | Value                                                                                                          |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| root SPF (`networthmatrimony.com`) | `v=spf1 include:_spf.mail.hostinger.com ~all`                                                                  |
| `mail.networthmatrimony.com` SPF   | `v=spf1 include:mailer91.com ~all`                                                                             |
| `mail.networthmatrimony.com` MX    | `mx1.mailer91.com`, `mx2.mailer91.com`                                                                         |
| root MX                            | `mx1.hostinger.com`, `mx2.hostinger.com`                                                                       |
| `_dmarc`                           | CNAME to `networthmatrimony.com.hosted-dmarc.mailer91.com`; that target holds an SPF value, not a DMARC policy |
| DKIM                               | no key: no `<selector>._domainkey` TXT answer on 12 December 2026                                              |

`mailer91.com` is MSG91's mail system. The root SPF covers mail sent from
`founder@` through Hostinger; it does not need an MSG91 include, because SPF
reads the envelope sender and MSG91 sends with a `mail.networthmatrimony.com`
address. That subdomain has its own SPF, and `aspf=r` lets it align with the
root From, `noreply@networthmatrimony.com`. Adding `include:mailer91.com` to
the root would only widen who may send as the root name.

To check the envelope sender, send one test email from the app, open its
headers, and read `Return-Path`:

- `...@mail.networthmatrimony.com` — as intended; no record changes.
- `...@networthmatrimony.com` — MSG91 is sending as the root, so add
  `include:mailer91.com` to the root SPF before `~all`, and keep the Hostinger
  include in the same record.

The `_dmarc` record does not work. A DMARC lookup follows the CNAME and reads a
TXT record that must begin `v=DMARC1`. This target begins `v=spf1`, so a
receiver finds no DMARC policy and treats the domain as one that has none. Mail
still delivers, but nothing tells a receiver what to do with a message that
fails SPF, and the `From` name is easy to forge. No DKIM key exists on the
domain either, so no receiver can check that a message came from the sender it
names.

To get a policy and a signature that both work:

- Replace the `_dmarc` CNAME with a TXT record that holds this value. Delete
  the CNAME first: a name cannot hold a CNAME and another record at once.

```txt
v=DMARC1; p=none; rua=mailto:founder@networthmatrimony.com; aspf=r; adkim=r
```

Change `rua` to a mailbox you read. `p=none` only reports; it does not block
mail, which is what you want while you learn what fails.

- Add the DKIM key that MSG91 holds for the domain. Open MSG91 → Email →
  Domains → the domain, and copy its DKIM row into hPanel as a TXT record named
  `<selector>._domainkey`, with the value MSG91 shows. The signing name is the
  root `networthmatrimony.com`, so the record must sit at that name and not at
  `mail.`. If MSG91 only offers a name under `mail.`, ask them for the root
  record, or the signature will not line up with the `From` name.

Check both records from outside:

```bash
nslookup -type=TXT _dmarc.networthmatrimony.com 8.8.8.8
nslookup -type=TXT <selector>._domainkey.networthmatrimony.com 8.8.8.8
```

The first has to answer `v=DMARC1`, not `v=spf1`. Then send one code email and
read its headers: `Authentication-Results` should say `spf=pass`, `dkim=pass`
and `dmarc=pass`. After two weeks of reports in which SPF and DKIM pass, change
`p=none` to `p=quarantine` in a change of its own, so a failure names one step.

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
- **The site loads but `/api` answers 502.** The proxy could not reach the API.
  Its log line names the reason, which is the quickest way to tell a wrong
  `API_ORIGIN` from a sleeping API. A free API sleeps after 15 idle minutes and
  takes about a minute to wake, so one 502 is not a fault; a 502 that repeats is.
