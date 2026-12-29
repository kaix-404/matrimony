# Switching on identity verification (D9)

Identity verification is mandatory before a member can browse **or be seen**, so
while it is off nobody can pass the gate and `can_discover` is false for every
account — including a profile that has been approved. The API stays up and fails
closed: every attempt to start a session answers `503`.

This is the whole switch-on. It is four settings, one optional 2FA key and one
webhook URL; there is no code change.

## 1. Get the credentials

Cashfree Secure ID (DigiLocker flow). Two values come out of the dashboard:

- a **client id** and **client secret** for Secure ID,
- the pair is per environment: sandbox credentials against the production host
  are rejected with a validation error, not a "wrong host" message.

D9 only asks for Aadhaar, and the gateway requests `document_requested:
['AADHAAR']` with `user_flow: 'signin'`. Nothing else is collected, and no raw
Aadhaar number is ever stored — the schema has no column that could hold one.

## 2. Set the environment variables

On Render, service `matrimony-api-2bmy` → Environment:

| Key                       | Value                                                  |
| ------------------------- | ------------------------------------------------------ |
| `CASHFREE_CLIENT_ID`      | client id from Secure ID                               |
| `CASHFREE_CLIENT_SECRET`  | client secret                                          |
| `CASHFREE_ENVIRONMENT`    | `sandbox`, then `production` once Cashfree approves it |
| `CASHFREE_2FA_PUBLIC_KEY` | optional, the public key from section 3a               |
| `CASHFREE_PROXY_URL`      | optional, HTTP(S) proxy with a fixed IPv4 (section 3a) |

They are declared as secrets in `render.yaml`, so a Blueprint sync asks for them
rather than carrying values in the repository. Leaving them empty is not a crash:
`CashfreeVerificationGateway` logs
`CASHFREE_CLIENT_ID/CASHFREE_CLIENT_SECRET are empty — identity verification will reject`
at boot and refuses each session, which is what the 503 in the app is.

## 3. Register the webhook

In the Cashfree dashboard, point the Secure ID webhook at:

```
https://matrimony-api-2bmy.onrender.com/api/v1/verification/webhook
```

The signature is base64 of `HMAC-SHA256(client secret, timestamp + raw body)` —
there is no separate webhook secret to set. The `x-webhook-timestamp` and
`x-webhook-signature` headers are both required, and a missing either is one
rejection message, not a hint about which was missing. The route verifies the
signature against the raw bytes, so nothing between Cashfree and the API may
re-serialise the body; the global JSON body parser already keeps `rawBody` for
this route and for the payment webhook.

No `redirect_url` is sent when the session is created. The consent screen reports
back through this webhook and the app re-reads `GET /verification/status` when it
regains focus, so there is no web page to return to.

## 3a. The 2FA public key, with IP whitelisting

Cashfree requires two checks on every Secure ID call: the caller's public IPv4
address must be whitelisted in the dashboard, and, when Public Key is on, the
call must also carry a signature in `x-cf-signature`. Cashfree's docs (checked
21 December 2026) say IP whitelisting is mandatory in sandbox and production,
and a valid signature does not replace it. Render's outbound addresses are
shared and can change, so Render calls need a fixed outbound IPv4 address (for
example a NAT gateway or proxy) that is whitelisted; the signature alone will
not make them pass.

1. In the Secure ID dashboard: **Developers → Two-Factor Authentication**.
   Click **Switch Method** and choose **Public Key** — this is the step that
   changes the active method. The **Select 2FA Method** drop-down does not
   change it: it only adds IP addresses or generates keys for the method that
   is already active. Then select **Public Key** in the drop-down and click
   **Generate Public Key**. Only one key can be active, and it downloads once.
   Under **IP Whitelist**, add the public IPv4 address of every machine that
   calls the API — IP whitelisting applies in both cases.
2. Set `CASHFREE_2FA_PUBLIC_KEY` to the contents of that `.pem` file. It is the
   _public_ half: Cashfree keeps the private half, which is what decrypts the
   signature, so there is no private key to copy here.
3. Redeploy. The boot log says `Cashfree Secure ID 2FA signatures are enabled`
   when the key parsed, and names `CASHFREE_2FA_PUBLIC_KEY` as unusable when it
   did not. `GET /health/ready` answers the same as
   `checks.identityVerificationSignature`: `up`, `off` or `down`.
4. When the API host's outbound IPv4 address can change, set
   `CASHFREE_PROXY_URL` to an HTTP(S) proxy that has a fixed public IPv4 address,
   for example `http://user:pass@proxy-host:port` or `https://proxy-host:port`.
   Every Secure ID call then goes through that proxy; the rest of the API stays
   on its own network path. Whitelist the proxy's IPv4 address at Cashfree, not
   the API host's. The boot log says `Cashfree Secure ID calls go through
CASHFREE_PROXY_URL.` when it is in use, and names the variable as unusable
   when it is not. A URL that is not `http://` or `https://` is rejected at
   boot; an unusable value passed directly to the gateway logs an error and
   calls Cashfree direct. The value is never logged, because it can hold a
   username and password. Leave it empty to call Cashfree directly.

Checked 14 December 2026: production answers `identityVerification` `up` and
`identityVerificationSignature` `off`, and the sandbox refuses an unsigned call
with `403 IP not whitelisted`. On 21 December 2026 production answered
`identityVerificationSignature` `up` early in the day. After the calling IPv4
address was added to the sandbox IP whitelist and a new Public Key was generated,
`npm run keys:check` from the operator machine passed: the sandbox host accepted
the signed read and answered HTTP 404 because the test session id does not
exist. The sandbox credentials and the 2FA key now work together. Later on
21 December production answered `identityVerificationSignature` `down` — the key
set on Render is the bare Base64 public key that the sandbox dashboard shows,
and the parser did not accept that shape. The parser now accepts it too, and
production readiness answered `up` again.

On 21 December the full sandbox DigiLocker flow worked from Render. The first
attempts failed with HTTP 403 `IP not whitelisted` and named the service's
outbound address, `74.220.52.69`. After that address was added to the sandbox IP
whitelist, the API created a session and the app redirected to DigiLocker. That
address is one of Render's shared region addresses and can change; if a later
attempt fails with 403, the log names the new address and it must be added to
the whitelist too. `CASHFREE_PROXY_URL` (step 4) gives the calls one fixed
address instead. Production still needs its own key and whitelist from the
production dashboard (section 3b).

The value can be pasted four ways, all accepted: the PEM with real newlines, the
same PEM as one line with `\n` escapes, the whole file Base64-encoded, or the
bare Base64 public key that the Cashfree sandbox dashboard shows (the DER body
without the PEM header lines).

Each call encrypts `{client id}.{unix seconds}` with that key (RSA-OAEP, SHA-1)
and sends the Base64 result as `x-cf-signature`, with `x-api-version`. A
signature is valid for five minutes, so it is built per request rather than
cached. Leaving the setting empty means no signature is sent; the call succeeds
only while the calling IPv4 address is whitelisted and Public Key is off.

## 3b. Moving to production once Cashfree approves

Sandbox and production are two sets of credentials against two hosts, and
`CASHFREE_ENVIRONMENT` is the setting that picks the host. `render.yaml` carries
it as `value: sandbox`, so changing it in the dashboard alone lasts only until
the next Blueprint sync, which puts the pinned value back. The switch is both
places or it is not a switch: change `render.yaml`, commit it, and let the deploy
carry it — the dashboard is then the record of what is running, not the source of
it.

The rest is section 2 with production values: the client id and secret from the
production **Secure ID** app, and section 3a done again in that dashboard,
including a whitelisted calling address, since sandbox and production are
separate dashboards and nothing generated in one is registered in the other.

Re-register the webhook — this is not optional. Section 3's URL was registered
in the sandbox dashboard, which production never reads, and the signature is an
HMAC over the _client secret_, so a webhook left registered against the sandbox
secret fails verification on every callback. Register the same URL in the
production dashboard before the first real member reaches the consent screen.

No code changes, and readiness will not tell you whether it took:
`checks.identityVerification` answers from whether the two values are present,
not from which host they are for, so `up` is equally true of a half-switched
deployment. The boot log is the one place that names the host —
`Cashfree Secure ID configured against https://api.cashfree.com/verification`
instead of `https://sandbox.cashfree.com/verification` — so read it in the
deploy log rather than inferring the environment from `/health/ready`.

## Checking the credentials from a terminal

`npm run keys:check` asks each provider one read-only question and prints one
line per answer, so "the variable is set" and "the vendor accepts it" stop
being the same statement. It covers the Razorpay key pair, the Cashfree Secure
ID pair, the MSG91 authkey behind SMS and the one behind email, the Firebase
service account and the object-storage bucket. On the Cashfree rows it also
says whether the 2FA key parsed and whether the call was signed.

It prints no secret value, not even part of one: a line names the variable and
quotes the vendor's answer. Read-only means no charge, no message and no record
— the Secure ID call reads a session that does not exist, so it is refused
before any work starts.

A line that says the key parsed and the call was signed, yet the account still
asks for an IP whitelist, means the calling address is not whitelisted, the
dashboard's Public Key check is not on, or both. Whitelist the calling IPv4
address and confirm **Switch Method** is set to **Public Key**. Exit code 1
means at least one credential was refused.

## 4. Prove it

1. Restart or redeploy the API, then read the boot log: it should say
   `Cashfree Secure ID configured against https://sandbox.cashfree.com/verification`
   (or the production host) instead of the warning.
2. In the app, open **Verify your identity** and start the check. Expected: a
   consent URL opens instead of `503`.
3. Finish the DigiLocker consent in that browser tab, then tap **Check status**.
   Expected: `identity_verified` true on `GET /auth/me` and in the console's
   member view.
4. The setup fee is the other half of `can_discover` — with identity verified and
   the fee unpaid, the member still cannot browse. Paying it is the last step
   before two members can actually find each other.

## Checking that a deploy actually picked the credentials up

`GET /api/v1/health/ready` reports `checks.identityVerification` as `up` or
`down`. It is informational — the API stays `ok` when KYC is off, because every
other surface works — but it answers "did my environment change reach the
process?" without a login, which the 503 on `/verification/initiate` cannot:
that status is identical whether the credentials are missing or Cashfree
rejected them. If readiness says `down`, the values are not in the running
container; if it says `up` and initiate still fails, the vendor refused the
request and the API log names the reason.

The variable names are `CASHFREE_CLIENT_ID`, `CASHFREE_CLIENT_SECRET`,
`CASHFREE_ENVIRONMENT`, `CASHFREE_2FA_PUBLIC_KEY` and `CASHFREE_PROXY_URL`, and a
value wrapped in quotes is sent with the quotes (surrounding whitespace is
trimmed, quotes are not).

`checks.identityVerification` answers only whether the client id and secret are
in the process. `checks.identityVerificationSignature` answers the other half,
and it has three states because there are three deployments: `up` — a key is set
and it parsed, so every call is signed, though Cashfree still requires the
calling IPv4 address to be whitelisted; `off` — no key is set, so calls are not
signed and succeed only from a whitelisted address; `down` — a key is set but
cannot be read, and the vendor answers every call with `x-cf-signature missing`. On a host with
changing outbound addresses, `off` is the state worth changing and `down` is the
one to fix; the boot log names the variable in both.

## The fallback that does not need Cashfree: manual document review

If the supplier cannot be used at all — in production it refuses this
deployment's IP addresses, which made the API answer `503` to every attempt — the
member can verify by uploading a copy of their Aadhaar instead. It reaches the
same state: the row is `VERIFIED`, `identityVerifiedAt` is set, and an account in
`PENDING_VERIFICATION` moves to `AWAITING_SETUP_FEE`, exactly as a DigiLocker
success does.

- **Member side.** The verification screen offers _Upload your Aadhaar instead_.
  The file is a JPEG/PNG/WebP or PDF up to 10 MB (the website posts it through
  the API, for the same CORS reason the other uploads do). Submitting records an
  `AADHAAR_PROCESSING` consent with `manual-document-v1` and writes the row as
  `PENDING` with the object key. Nothing is verified by submitting.
- **Console side.** **Identity checks** shows the row with _Open document_ — a
  signed link that expires in minutes, never a stored URL — plus **Approve
  identity** and **Reject** with a reason. Both are behind `identity_verify:review`
  (Moderation Admin holds it; support's `identity_verify:read` does not) and both
  write an audit line.
- **A rejection** sets `FAILED` with `MANUAL_DOCUMENT_REJECTED` and the reviewer's
  note as `failureReason`, pushes the member a notification, and leaves the
  account in `PENDING_VERIFICATION` so they can upload a clearer copy.
- **Retention.** The document copy is kept as the evidence for the decision and is
  erased (key and MIME type nulled, `nameOnId` cleared) by the account-retention
  sweep when the account is anonymised. The object itself is left to the storage
  lifecycle sweep, like deleted photos.

Turning on Cashfree is still preferable when it works: it keeps no copy at all.
Nothing needs to be turned off once it does — a member who verified manually
keeps the verification, and a DigiLocker attempt only starts for an account that
is not already `VERIFIED`.

## What is still not automatic

An identity check that the vendor never calls back about stays `PENDING`; there is
no sweeper that expires it. The member is not stranded, though: the app compares
the attempt's `providerReferenceExpiresAt` with the status and, once the session
has lapsed, replaces "waiting" with a request for a new link. Re-initiating
overwrites the stuck row, so a fresh attempt needs no operator. The console's
**Identity checks** queue only shows such a row (filter **Awaiting member**); no
administrator action expires a DigiLocker attempt — the only decisions the console
takes are on manually uploaded documents.
