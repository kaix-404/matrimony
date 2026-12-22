# Custom domain

The client owns `networthmatrimony.com`. This page records which name each
service answers on and how the DNS records are set.

Checked 22 December 2026: the website and member app answer on
`networthmatrimony.com` and `www.networthmatrimony.com` through Vercel, and the
admin console answers on `admin.networthmatrimony.com` through Vercel. The API
has no name on this domain: it answers on
`matrimony-api-2bmy.onrender.com`, and the site proxy, the mobile app and the CI
checks use that address.

`matrimony-website` is the Vercel project for the website and
`matrimony-admin` is the Vercel project for the admin console. The Render
website service `networth-matrimony` and the Render admin service
`matrimony-admin-o9o2` were removed on 22 December 2026 after their domains
passed on Vercel.

## Which name serves what

| Name                            | Service                   | Where                       |
| ------------------------------- | ------------------------- | --------------------------- |
| networthmatrimony.com           | Website and member app    | Vercel `matrimony-website`  |
| www.networthmatrimony.com       | The same site, same pages | Vercel `matrimony-website`  |
| admin.networthmatrimony.com     | Admin console             | Vercel `matrimony-admin`    |
| matrimony-api-2bmy.onrender.com | NestJS API                | Render `matrimony-api-2bmy` |

The website DNS records in hPanel are:

- root `networthmatrimony.com`: **A record `@` to `216.198.79.1`**;
- `www`: **CNAME to `20e52352f815b7a0.vercel-dns-017.com`**.

The admin console record in hPanel is:

- `admin`: **CNAME to `11aa0efcfc7331e.vercel-dns-017.com`**.

The apex does not redirect to `www`. Both names serve the same pages directly.
Vercel shows the current DNS targets in the project under **Settings →
Domains**. Use the values Vercel shows if they differ from the values above.

`api.networthmatrimony.com` was dropped on 14 December 2026 and is not in the
zone. Do not add it back without changing the site proxy, the app and the CI
checks in the same commit: while it does not resolve, the site's `/api` answers 502.

`API_CORS_ORIGINS` still names both the console's domain and its old Render name,
for one more deploy, because a browser that has the console open from the old
address still calls the API. Drop the Render name when nothing loads from it.

Email is not part of the website switch: `noreply@` and
`founder@networthmatrimony.com` are already the sending and reply addresses, and
their DNS records live with the mail provider. Do not replace those records.

## Changing the website DNS records

The domain's nameservers are Hostinger's (`athena.dns-parking.com`,
`apollo.dns-parking.com`), so the zone is edited in **hPanel → Domains → DNS /
Nameservers → DNS records**.

1. In the Vercel project, open **Settings → Domains** and add or check the name.
   Vercel shows the DNS value to use.
2. In hPanel, change only the website records:
   - root `networthmatrimony.com`: the A record `@` to the Vercel value
     (`216.198.79.1` at this writing);
   - `www`: the CNAME to the Vercel value
     (`20e52352f815b7a0.vercel-dns-017.com` at this writing).

   Do not change MX, SPF, DKIM, DMARC, `mail.` or `admin.` records.
   Do not add an AAAA record.

3. Wait for the certificate, then check both names with the commands below.

A plain CNAME is not allowed at a root name by the DNS standard, which is why
the root needs an A record or an ALIAS. Hostinger gives this domain A records
for the root.

Do not delete the existing mail records: MX, SPF, DKIM and DMARC on the root
belong to email and are unrelated to these names. On this domain the MX records
are `mx1.hostinger.com` and `mx2.hostinger.com`.

No CAA record exists on the domain, and no AAAA record exists on any name, so
neither can block the certificate. An AAAA record added later can interfere;
delete it. A CAA record added later must list the certificate authority the
provider uses, or issuance fails for every name.

The old Render values `216.24.57.1` (root A),
`networth-matrimony.onrender.com` (`www` CNAME) and `2.57.91.91` (Hostinger
parking) must not be used for the website.

## Admin console on Vercel

The admin console runs on Vercel in the project `matrimony-admin`. In hPanel,
the `admin` CNAME points to `11aa0efcfc7331e.vercel-dns-017.com`.

To change the admin DNS record later, add or check `admin.networthmatrimony.com`
in that Vercel project under **Settings → Domains**, then replace only the
`admin` CNAME with the value Vercel shows and wait for the certificate.

## Check the names

```bash
nslookup -type=A networthmatrimony.com 8.8.8.8
nslookup -type=CNAME www.networthmatrimony.com 8.8.8.8
nslookup -type=CNAME admin.networthmatrimony.com 8.8.8.8
curl -sS -o /dev/null -w "%{http_code}\n" https://networthmatrimony.com/
curl -sS -o /dev/null -w "%{http_code}\n" https://www.networthmatrimony.com/
curl -sS -o /dev/null -w "%{http_code}\n" https://admin.networthmatrimony.com/
curl -sS -o /dev/null -w "%{http_code}\n" https://matrimony-api-2bmy.onrender.com/api/v1/health/live
```

Expected DNS answers:

- `networthmatrimony.com` A `216.198.79.1`;
- `www.networthmatrimony.com` CNAME `20e52352f815b7a0.vercel-dns-017.com`;
- `admin.networthmatrimony.com` CNAME `11aa0efcfc7331e.vercel-dns-017.com`.

Vercel can issue one certificate for the apex and a second certificate for
`www`. If `www` fails the certificate check right after DNS changes, wait and
check again. Confirm the certificate name with:

```bash
echo | openssl s_client -servername www.networthmatrimony.com -connect www.networthmatrimony.com:443 2>/dev/null | openssl x509 -noout -text | grep -A1 "Subject Alternative Name"
```

## Other services that use the domain

- The Cashfree webhook is
  `https://matrimony-api-2bmy.onrender.com/api/v1/verification/webhook`. It
  names the Render API address, because the API has no name on the domain.
  Set it in both the sandbox and production dashboards.
- The Play Console data-deletion URL is
  `https://networthmatrimony.com/delete-account`.

## The mail records on this domain

Email is separate from the web names above, but it sits in the same zone,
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

- **`curl` says `Could not resolve host`.** The record is missing or still
  propagating. Check the record in hPanel and with `nslookup` against `8.8.8.8`.
- **`curl` says the certificate does not match.** Wait for Vercel to issue the
  certificate for that name. Check the domain status in the Vercel project. If
  the DNS record still shows an old Render value, fix it as in the steps above.
- **The site loads but `/api` answers 502.** The proxy could not reach the API.
  Check `https://matrimony-api-2bmy.onrender.com/api/v1/health/live` directly.
  A free API sleeps after 15 idle minutes and takes about a minute to wake, so
  one 502 is not a fault; a 502 that repeats is.
- **An old address stops working.** `networth-matrimony.onrender.com`,
  `matrimony-admin-o9o2.onrender.com` and `216.24.57.1` no longer serve the
  site or console. Use `networthmatrimony.com`, `www.networthmatrimony.com` or
  `admin.networthmatrimony.com`.
