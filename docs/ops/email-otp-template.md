# The verification email template (MSG91)

**What this is:** the one email this app sends — the six-digit code that
verifies an address when a member adds or moves it. The client asked us to write
the template and to receive the API key; this is the text created in MSG91. The
domain is purchased and set up, and the authkey is set on production: readiness
reports `email` and `emailTemplate` up (checked 23 December 2026). On 23
December 2026 the template below was created in MSG91 (numeric id `84706`, slug
`networth_matrimony_verification_code`), approved, and proved by a real send to
a Gmail inbox: the subject and body matched §2 and §3 and the code rendered in
the `otp` slot. The delivered sender was
`Networth Matrimony <noreply@mail.networthmatrimony.com>`. `EMAIL_TEMPLATE_ID`
on Render now holds the template slug, but Render could not deploy the change
because its build minutes are exhausted, so the running API still sends
MSG91's generic `global_otp` template until the next successful deploy (§5).

**Why it is a template rather than free text:** MSG91 sends an approved template,
not an arbitrary body, and it bills the send even when the template's variable
name does not match the one we fill. A mismatch is the quiet failure: the message
arrives with the code's slot empty, the member is stranded on the code screen,
and nothing reports an error.

## 0. Setting up the sending address, in MSG91's own steps

1. **Subscribe to an Email plan.** Until the account has one, the Email section
   stays disabled.
2. **Email → Domains → Add Domain.** The delivered test email came from
   `noreply@mail.networthmatrimony.com`, on the `mail.` subdomain; a subdomain
   such as `mail.` is what MSG91 recommends. You do not have to create it at
   your registrar first — entering it in MSG91 is enough. What matters is that
   the sender in `EMAIL_FROM_ADDRESS` sits on the domain whose records are
   verified.
3. **Click Verify → Domain Settings** lists the records to copy into your
   domain's DNS: two TXT records (SPF and DKIM) and one MX record. Add all three.
   The MX is for bounced mail; receivers may refuse a domain that has none.
4. **Wait for propagation — 30 minutes to 24 hours**, depending on the DNS
   provider — then click Verify until the domain shows a green tick.
5. **Publish a DMARC record too.** At `_dmarc.networthmatrimony.com`, a TXT
   record such as `v=DMARC1; p=none; rua=mailto:founder@networthmatrimony.com`
   does two things: it tells the receiving server what to do when SPF or DKIM
   fails, and it sends reports to the address in `rua=`. Start at `p=none` and
   watch those reports; MSG91's advice is then `p=quarantine` with a small
   `pct=`, raised over time, and finally `p=reject` once every sender you know
   passes. Without one, the receiver decides for itself — which is how a phishing
   message sent from your name still lands.
6. **Email → Templates → Create Template.** Name it, set the subject, choose
   HTML & Text Editor, and paste the copy from §2 and §3 with `{{otp}}` where
   the code goes. Submit it for approval: 10 to 30 minutes, and it has to be a
   transactional or OTP template — a promotional one can be rejected, and
   promotional email is not what MSG91 will send.
7. **Domain Settings → API Integration** holds the authkey, and the template
   list shows the template id: those two are what the app needs, with the sender
   address below.

An approved template cannot be edited: "Copy as Version" makes a draft that has
needs approving again.

## 1. What to create in MSG91

One transactional email template, with **one variable, named exactly `otp`** —
lower case, case-sensitive, and written the way MSG91's email templates read it:
**Handlebars, `{{otp}}`**. MSG91's API reference states the rule plainly: the
keys in `recipients[].variables` must match the variable names the template
references, exactly. A name that differs still sends, and the code's slot arrives
empty. The API sends this:

```json
{
  "template_id": "<the id MSG91 gives the template>",
  "from": { "email": "<the verified sender>", "name": "Networth Matrimony" },
  "reply_to": [{ "email": "founder@networthmatrimony.com" }],
  "recipients": [{ "to": [{ "email": "member@example.com" }], "variables": { "otp": "123456" } }]
}
```

The sender address has to sit on a domain verified in MSG91 — its SPF, DKIM and
MX records in place, and a DMARC record published — because an unverified
sender is refused, not merely deprioritised. The delivered test email showed
`Networth Matrimony <noreply@mail.networthmatrimony.com>`, on the verified
`mail.` subdomain; set `EMAIL_FROM_ADDRESS` to a mailbox on the domain those
records cover. The send API takes the template **slug**, not MSG91's numeric
template id: the numeric id `84706` returned HTTP 422 "The given data is
invalid", while the slug `networth_matrimony_verification_code` returned HTTP 200.

## 2. Subject

```
Your Networth Matrimony verification code
```

## 3. Body

```
Hello,

Your verification code is {{otp}}.

Enter it in the app within 5 minutes. It can be used once, and we will never ask
you for it by phone, email or message.

If you need a new code, you can ask for one after 60 seconds.

If you did not ask for this code, you can ignore this email — nothing changes on
your account.

Questions? Write to founder@networthmatrimony.com.

Networth Matrimony
```

Notes that are not decoration:

- **5 minutes** and **60 seconds** are not ours to choose: the API enforces
  `OTP_TTL_SECONDS` (default 300) and `OTP_RESEND_COOLDOWN_SECONDS` (default
  60). **Both have to change whenever either setting changes** —
  `npm run email-copy:check` reads the defaults and fails until the body, this
  note and §4 say the new figures. A longer TTL would otherwise leave the
  email lying about how long the code lives, and a longer cooldown would sell
  a wait the API refuses.
- **One code, one use.** Saying so stops a member re-entering an old code and
  reading the refusal as a fault.
- **"We will never ask you for it"** is the sentence that makes a phishing
  message recognisable as one.
- No prices, no plan names and no login link: this email carries a code, and a
  link in it would be a second thing to secure.
- In HTML, keep the code as text rather than an image, so it can be copied.

## 4. What the email needs from the client

1. `EMAIL_PROVIDER_API_KEY` — set on production: an MSG91 authkey that may send
   email, not the SMS one unless the same key carries both. Readiness reports
   `email` and `emailTemplate` up (checked 17 December 2026). Keep this step
   for rotating the key or setting up another deployment.
2. `EMAIL_TEMPLATE_ID` — set in Render to the template slug
   `networth_matrimony_verification_code` (MSG91 numeric id `84706`), not the
   numeric id. Render accepted the change on 23 December 2026 at 9:40 PM and
   started a deploy, which failed in 1.2 s because the workspace has no build
   minutes left; the running API (revision `f35e0cf`) still sends `global_otp`
   until a deploy succeeds.
3. `EMAIL_FROM_ADDRESS` — let it match the verified sender; the 23 December
   2026 test email was delivered from
   `Networth Matrimony <noreply@mail.networthmatrimony.com>`.
4. If the variable could not be named `otp`, say what it is called; the API reads
   the name from `EMAIL_OTP_TEMPLATE_VAR` and logs the one it sends.
5. If `OTP_TTL_SECONDS` or `OTP_RESEND_COOLDOWN_SECONDS` is not left at its
   default, say the values: the body's "5 minutes" and "60 seconds" have to be
   reapproved with them.
6. `EMAIL_REPLY_TO` is optional and already defaults to
   `founder@networthmatrimony.com`, so a member replying to the email reaches a
   person instead of the no-reply sender. Give another address only if replies
   should go elsewhere.

Send the key through Render's environment rather than a message: anything pasted
into a chat stays in that chat's history. `EMAIL_FROM_NAME` already defaults to
`Networth Matrimony` and needs no answer unless the display name should differ.

## 5. How it gets proven

Proven on 23 December 2026. A test send with template
`networth_matrimony_verification_code` and variable `otp` reached a Gmail inbox
at 9:22 PM from `Networth Matrimony <noreply@mail.networthmatrimony.com>` with
subject "Your Networth Matrimony verification code" and the body in §3, with
the code in the `otp` slot. An earlier send using `global_otp` had reached Gmail
with the code in place but with MSG91's generic copy (subject "Your OTP", body
"Hi,. Welcome to ! ...").

`GET /health/ready` reports `email` and `emailTemplate` up (checked 23 December
2026), which means the credentials are present. The template is approved and the
test send is correct. What remains is to apply
`EMAIL_TEMPLATE_ID=networth_matrimony_verification_code` in the running
production service through a successful Render deploy (blocked by the build
minutes until the end-of-month reset, or by a plan or spend-limit change), then
confirm that one email from the app uses the new template.

`checks.emailTemplate` names which of the two values is missing while
`checks.email` is `down`: `down` is the template id, and `up` means the authkey,
because the sender and the variable name are pinned in `render.yaml`. The boot
line spells the same pair out, as `email (template id)` or `email (authkey)`.
