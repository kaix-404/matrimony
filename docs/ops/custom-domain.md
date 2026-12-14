# Custom domain

The client owns `networthmatrimony.com`. This page is the switch from Render's
hostnames to that domain, in the order that keeps the site up throughout.

The repository points at Render's hostnames while the records are being set up.
The switch to the names below is one commit, written ahead of the DNS change and
applied only when all three names answer (Step 4). Render keeps the
`onrender.com` names as aliases, so both sets of addresses work afterwards.
Steps 1 to 3 still describe the setup, for a name added later.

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

This commit is the switch, written before the DNS change. Apply it only when
all three names answer, because the API address it sets does not resolve until
then. The list below is also the checklist for any name added later:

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

## Cutover day

Run this when the three names answer. Do the commit steps first and the two
dashboards after: both point at a name that only works once the deploy is live.

**Check the names.** Not the intent:

```bash
nslookup -type=A networthmatrimony.com 8.8.8.8
nslookup -type=CNAME www.networthmatrimony.com 8.8.8.8
nslookup -type=CNAME api.networthmatrimony.com 8.8.8.8
curl -sS -o /dev/null -w "%{http_code}\n" https://api.networthmatrimony.com/api/v1/health/live
```

**Merge the switch.** `ef72efa` is the commit on `domain-switch`:

```bash
git switch main
git pull --ff-only
git merge --ff-only domain-switch
```

If `--ff-only` refuses, `main` moved. Rebase the branch on `main` and merge
again. A rebase changes the commit sha, so use the new one in the next step.

**Bump the report, then push.** Two commits, the switch and the report:

```bash
npm run report:build -- --commit ef72efa
git add docs/reports
git commit -m "Bump the status report to ef72efa"
git push origin main
```

**Check the live site.** Wait for the API and website deploys. Then open
`/healthz`, sign in, upload one photo and ask for one email code.

**Move the Cashfree webhook.** In the Secure ID dashboard, set the webhook to
`https://api.networthmatrimony.com/api/v1/verification/webhook`. Do it in both
dashboards: sandbox and production are separate, and a webhook left on the old
host or on the sandbox secret fails on every callback.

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
- **The site loads but `/api` answers 502 after the switch.** The proxy could not
  reach the API on its new name. Its log line names the reason, which is the
  quickest way to tell a DNS fault from a sleeping API.
