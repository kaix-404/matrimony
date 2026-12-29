# Switching on store-review access

This is step 5 of `docs/plan/reviewer-access.md`. Two settings let a store
reviewer into the app without an Indian number that receives SMS, without an
Aadhaar check and without the ₹17.70 setup fee. Both settings are off by default,
and with either one empty nothing about registration, sign-in or discovery
changes.

The code is a fixed secret. Anyone who has it, and the number it belongs to, is
the reviewer as far as the API is concerned — so it belongs in the store review
notes and nowhere public, and it is rotated after every review cycle.

## 1. Set the environment variables

On Render, service `matrimony-api-2bmy` → Environment:

| Key                      | Value                                                                                  |
| ------------------------ | -------------------------------------------------------------------------------------- |
| `REVIEW_ACCOUNT_MOBILES` | The reviewer's 10-digit mobile number, comma-separated if there is more than one       |
| `REVIEW_ACCOUNT_CODE`    | The code the reviewer types instead of an SMS code; exactly 6 digits                   |
| `REVIEW_ACCOUNT_BANDS`   | Optional. Empty means all four seeded bands, in both directions; set it only to narrow |

`REVIEW_ACCOUNT_CODE` must be exactly 6 digits: the app's code field and
`VerifyOtpSchema` accept only six digits, so any other value fails before the
review branch is reached. `npm run review:readiness` rejects anything else.

All three are declared in `render.yaml` with `sync: false`, so a Blueprint sync
asks for values rather than carrying them in the repository.

They are read once, at boot, like every other setting in `env.ts`. A change in
the dashboard does not reach the running process: redeploy the API after setting
them (Render → Manual Deploy → Deploy latest commit, or a Blueprint sync), and
again after every rotation.

The feature is on only when **both** the list and the code are set. One of them
alone leaves it off, which is deliberate: a list pasted without a code must not
open a door, and a code without a list has no number to answer for.

## 2. What a reviewer's sign-in does

The reviewer signs in from the app exactly as a member would. Three things differ,
and only for an allowlisted number.

- **Request.** `POST /auth/otp/request` mints a row as usual; the SMS budget and
  the resend cooldown apply unchanged. If no message can be sent — the provider is
  unconfigured, or it rejects the send — a reviewer gets `200` with
  `delivery_warning` instead of the `503` a member would see, and the row is kept.
  Discarding it would expire the only row their code can answer.
- **Verify.** `POST /auth/otp/verify` accepts `REVIEW_ACCOUNT_CODE` for that number
  in place of the SMS code, compared in constant time against a live, unexpired,
  unconsumed row with attempts left. A wrong code spends an attempt and answers
  `{ verified: false }`, exactly as a wrong SMS code does, so the branch cannot be
  probed.
- **Provisioning.** On the first successful sign-in — registration completion, or
  a sign-in to an account that already exists — the account is entitled, in one
  transaction, before the response is built:

  - `status` becomes `ACTIVE` (reason `REVIEW_ACCOUNT`);
  - `identityVerifiedAt` and `setupFeePaidAt` are set, the fee via
    `setupFeePaymentId`;
  - a `Payment` row: `ADMIN_GRANT`, `SETUP_FEE`, `0.00`, `SUCCESS`, with
    `idempotencyKey` `review-account:<userId>`;
  - an `IdentityVerification` row: `status VERIFIED`, `provider DIGILOCKER`,
    `vendor CASHFREE`, `providerReference` `REVIEW_ACCOUNT` — the marker is what
    keeps it from ever being read as a real check;
  - a `Profile` row: approved, visible, titled **Store Reviewer**, with an about-me
    that says what it is;
  - a `PartnerPreference` row with both configured flags set, and `UserDiscoveryCategory`
    plus `UserVisibilityCategory` rows for the bands — discovery searches the first
    and the two-way rule needs the second, so without them every screen is empty.

The number, the bands and the granted fee are the operator's only choices. Which
band the reviewer registers under is theirs, from the ordinary registration
screen; the band rows then open every band anyway.

## 3. Prove it

First, before anything below: from a checkout with the production `DATABASE_URL`
exported (the script reads the root `.env` otherwise), with the same
`REVIEW_ACCOUNT_MOBILES` and `REVIEW_ACCOUNT_CODE` the service runs with, run

```bash
npm run review:readiness
```

It is read-only, so it is safe to repeat. Green means both settings are set,
every band the reviewer can see has a current price, and each band has at least
one approved, fee-paid profile that discovery would actually return. Anything red
exits non-zero and names the band and which half is missing. Run it again after
rotating the code, after publishing a price, and the morning of submission.

1. Redeploy, then request a code for the reviewer number and verify it with
   `REVIEW_ACCOUNT_CODE`. Expected: `{ verified: true, registration_required: true }`
   for a fresh number, or `tokens` if the account exists.
2. Complete registration. Expected: `201` with a token pair and, in `user`,
   `can_discover: true`.
3. `GET /auth/me` with the access token. Expected: `can_discover`, `identity_verified`
   and `setup_fee_paid` all true.
4. `GET /discovery`. Expected: a non-empty page once there are profiles in the
   bands — the demo profiles (`docs/ops/demo-profiles.md`) are the usual way to
   have some, or real members who accept the reviewer's band — **and** each of
   those bands has an active price.

   Both halves have to be there. An accepted band with no current price is
   dropped from the viewer's scope rather than served: discovery resolves the
   price of every band it might return (a `pricing_config` row for that band with
   `effectiveTo` null is the current one; publishing a version closes the previous
   row) and filters out any band it cannot quote, because a card with no unlock
   price cannot be rendered. So a reviewer can hold an approved profile, a granted
   fee and the right band rows and still see an empty feed, with nothing in
   `applied_categories` to suggest the rows are there. If `can_discover` is true
   and the feed is empty, publish a price for each band in the console's pricing
   screen before looking for a fault in the grant — the provisioning in section 2
   pays the setup fee and opens the bands, but it does not create prices.

5. Check the record rather than the response. The account's own payment row should
   read `ADMIN_GRANT` / `SETUP_FEE` / `0.00` / `SUCCESS`, and `audit_logs` should
   hold `review_account.sign_in` for the sign-in and one `review_account.provision`.
   Neither row carries the number or the code.

For the review window, `render.yaml` sets `SEED_DEMO_PROFILES` to `'true'` so
each band has its three fixtures; return it to `remove` after the review
(section 5). A band with no approved, fee-paid profile fails readiness because
the reviewer's feed would be empty.

`GET /health/ready` has no field for this path — it is a sign-in route, not a
provider — so the audit rows and the review's own `can_discover: true` are the
proof. If `can_discover` is false, the usual cause is an entitlement already on
the account (see the guardrail below), not a missing setting: a missing setting
fails at verify, before anything is written.

## 4. Rotate the code

1. Change `REVIEW_ACCOUNT_CODE` to a new 6-digit code in the Render dashboard and
   redeploy.
2. The old code stops working immediately, because the comparison is against the
   running environment and not against anything stored on the row. A code request
   issued before the rotation still answers — to the **new** code — until it
   expires (`OTP_TTL_SECONDS`, 5 minutes by default) or is consumed.
3. Update the store review notes in the same cycle. A submission whose notes carry
   the previous code is a reviewer stuck at the code screen.
4. Rotating the number list works the same way: remove the number, redeploy, and
   it is an ordinary member number again. An account already provisioned keeps its
   entitlement.

## 5. Switch it off after the review

1. Clear `REVIEW_ACCOUNT_MOBILES` (or the code) and redeploy. From that point the
   path is closed: the code is refused for every number and the SMS branches
   behave exactly as they did before.
2. Turning it off does not revoke what was granted. The reviewer's account stays
   `ACTIVE`, verified, fee-paid and visible, so suspend or delete it from the
   console once the review is done — an ordinary admin action, audited like any
   other.
3. Return `SEED_DEMO_PROFILES` to what it should be for real members: `false` to
   leave the fixtures in place, or `remove` to delete them
   (`docs/ops/demo-profiles.md`). The demo profiles were never "review only"; the
   review is simply the one time they must be on.

## Guardrails, and why the edge cases are quiet

- **Only a fresh account is provisioned.** Any account that already holds an
  entitlement — a paid setup fee, a real identity check, any payment row at all —
  is left untouched, and still gets a `review_account.sign_in` audit line. That is
  what stops an allowlisted number that collides with a real member from being
  re-granted or having a real verification overwritten.
- **Suspended and deleted accounts stay that way.** Being on the list is not a
  decision to lift a moderation action.
- **The code cannot be brute-forced cheaply.** Every wrong guess spends an attempt
  (`OTP_MAX_ATTEMPTS`, five by default), requests are capped at
  `OTP_MAX_REQUESTS_PER_NUMBER` per hour for the number and
  `OTP_MAX_REQUESTS_PER_SOURCE` per hour for the caller, and a resend waits out
  `OTP_RESEND_COOLDOWN_SECONDS` (60 seconds by default). That is the same budget
  a member's sign-in gets;
  the reviewer is not exempt from it.
- **Every use is greppable.** `review_account.sign_in` and
  `review_account.provision` are the two actions to watch; the second should
  appear once per reviewer account and never again for the same account.
- **The grant is not revenue.** `0.00` on an `ADMIN_GRANT` row keeps it separable
  in reconciliation and in the console's payment list, so the review does not
  distort a revenue figure.
