# A5 — Reviewer access path: implementation plan

**Status:** built — `a4f01bf`, 30 November 2026, against `main` at `774d3d5`. Written as a plan at `188c61b` and kept as the record of what was decided; section 3 is what shipped. The switch-on is `docs/ops/review-account.md`.
**Why it exists:** every screen sits behind three gates — an SMS one-time code, mandatory identity verification, and the ₹17.70 setup fee. A store reviewer has no Indian mobile, no Aadhaar to verify with, and will not pay. Both stores reject an app they cannot enter, and Apple asks for a demo account explicitly.

## 1. What the code actually requires today

Worth stating precisely, because it decides how much has to be built.

| Gate           | Where it is enforced                                                                                                                            | What a reviewer must satisfy                      |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| Sign-in        | `POST /auth/otp/request` + `/verify`; login accepts only 10-digit Indian mobiles                                                                | A code delivered to an Indian number              |
| Browsing       | `discovery.service.ts` `candidateWhere`: `user.status ACTIVE`, `setupFeePaidAt not null`, candidate profile `APPROVED`, two-way band acceptance | `setupFeePaidAt` set and status `ACTIVE`          |
| `GET /auth/me` | `registration.service.ts` `can_discover = live && ACTIVE && identityVerified && setupFeePaid`                                                   | `identityVerifiedAt` **and** `setupFeePaidAt` set |

Two things fall out of this and shrink the work:

- **Identity verification is not what gates discovery.** The shared candidate predicate deliberately omits it — an administrator approving the profile is the review that matters. Setting `identityVerifiedAt` is still needed for `can_discover`, which is what the app reads to decide whether to show the tabs at all.
- **A setup-fee grant already has a shape.** `PaymentProvider.ADMIN_GRANT` exists in the schema, and `admin.service.ts grantUnlock` is the precedent: a Super-Admin action that writes a payment row and an audit line. The plan reuses that shape rather than inventing a second way to say "paid".

## 2. Two options

### Option A — a real account, pre-approved (recommended if it is available)

No new authentication code at all. The client supplies **one Indian mobile number they control and can receive SMS on**. We then:

- 1\. Sign in once with it as a normal registration, so the account exists and the number is verified.
- 2\. Use the existing console actions: approve identity manually (Console → Identity checks → manual path), and grant the setup fee as an `ADMIN_GRANT` `SETUP_FEE` payment.
- 3\. Approve the reviewer's own profile and set its visibility to all bands.
- 4\. Put the number and sign-in instructions in the Play Console review notes.

**Cost:** roughly half a day of console work and a docs page. **Risk:** depends on the client producing a number they can receive an SMS on, so the registration is proven rather than assumed.

### Option B — an allowlisted reviewer number with a fixed code

For when the client cannot supply a receivable Indian number, which is the likely case for a Google reviewer abroad.

Adds a server-side allowlist and a documented access code. This is the option the rest of this plan specifies, because Option A is a subset of it — build B and A still works.

## 3. Option B, concretely

### 3.1 Configuration

| Env var                  | Default | Purpose                                                                                                                                                                                  |
| ------------------------ | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `REVIEW_ACCOUNT_MOBILES` | empty   | Comma-separated 10-digit numbers. Empty means the feature is off; no other code path changes.                                                                                            |
| `REVIEW_ACCOUNT_CODE`    | empty   | The code a reviewer types instead of an SMS code; exactly 6 digits, because the app and `VerifyOtpSchema` accept only six. Empty means the feature is off, even if the allowlist is set. |
| `REVIEW_ACCOUNT_BANDS`   | empty   | Optional band keys the provisioned account is made visible in, defaulting to all four.                                                                                                   |

Both are declared in `render.yaml` with `sync: false`, following every other secret, and read through `env.ts` with `.default('')` so no deployment breaks by omission. Neither is a member-facing value and neither is ever logged.

### 3.2 Sign-in flow

- 1\. **Request** (`otp.service.issue`): unchanged for everyone. For an allowlisted mobile the row is still created, the budget still applies, and the SMS is still attempted — a reviewer on an Indian number gets a real code. If the send fails, the request does **not** 503 for an allowlisted number; it returns the existing `delivery_warning` shape instead, so the reviewer can proceed to step 2.
- 2\. **Verify** (`otp.service.verify`): the SMS code path is untouched. An additional branch accepts `REVIEW_ACCOUNT_CODE` **only when** the mobile is on the allowlist, the env code is non-empty, the row is unexpired and unconsumed, and the attempt counter has not run out. The comparison is constant-time, and the failure message is the same one a wrong code gets, so the branch is not discoverable.
- 3\. **Success** consumes the row exactly as a normal code does — one reviewer sign-in per issued code — and writes `AuditService.record({ action: 'review_account.sign_in', resourceType: 'user', resourceId, reason: 'store review' })`. `actorAdminId` stays null, which the column already allows.

### 3.3 Provisioning on first sign-in

Idempotent, keyed on the user id, run once after the first successful reviewer sign-in:

- `identityVerifiedAt = now`, plus an `IdentityVerification` row with `status VERIFIED`, `provider DIGILOCKER`, `vendor CASHFREE`, and a `failureReason`/source marker of `REVIEW_ACCOUNT` so it is never mistaken for a real check.
- A `Payment` row: `provider ADMIN_GRANT`, `purpose SETUP_FEE`, amount `0.00`, status `SUCCESS`, and `setupFeePaidAt`/`setupFeePaymentId` set from it. A grant row rather than a bare timestamp keeps reconciliation and the admin payment list honest about where the entitlement came from.
- `UserStatus.ACTIVE`, so `can_discover` becomes true and the app opens its tabs.
- A `Profile` row marked `APPROVED` with neutral, obviously-demo content, and `DiscoveryVisibilityPreference` rows covering all bands so the reviewer's own account can be seen by the seeded members and the two-way rule has something to match.
- One audit row summarising the grant, with the fee amount and the reason.

**Guardrail:** the whole block is a no-op unless the mobile is on the allowlist _and_ the env code is set. A test asserts that with either unset, an ordinary registration is byte-for-byte what it is today.

### 3.4 Seeded profiles so the reviewer sees something

`SEED_DEMO_PROFILES` already creates twelve invented members, three per band, labelled as demo, on numbers in the reserved `90000000xx` block (`prisma/demo-profiles.ts`, `docs/ops/demo-profiles.md`). For review:

- Run with `SEED_DEMO_PROFILES=true` so the reviewer's band is populated.
- Confirm each demo profile is `APPROVED` and has at least one approved photo, since the photo gate is separate.
- Leave the reviewer's visibility preferences at all bands, so one screen shows a full result list.

The existing `remove` mode stays the way to clear them once real members arrive.

### 3.5 Audit trail and spending control

- `review_account.sign_in` on every reviewer sign-in — action, resource id, reason, no mobile number, no code.
- `review_account.provision` once, carrying the granted fee amount.
- The reviewer's number is recorded as a peppered hash (`mobile_ref`, the helper already in `otp.service`) in the sign-in log line, never as a number.
- Reviewer requests count against the normal OTP budget, so a leaked code still costs at most 10 codes an hour per number and 30 per source.
- An alert belongs with the existing health alerts: a `review_account.sign_in` outside a configured review window is worth a look, because it is the one path that can enter an account without an SMS.

### 3.6 Tests

Service level, in `otp.service.test.ts` and a new `registration.service` case:

- 1\. Allowlisted mobile + correct env code verifies, and consumes the row.
- 2\. Same mobile + wrong code fails with the ordinary wrong-code message.
- 3\. Non-allowlisted mobile + env code fails.
- 4\. Allowlisted mobile with `REVIEW_ACCOUNT_CODE` unset behaves exactly as today (no bypass).
- 5\. Provisioning is idempotent: a second sign-in creates no second payment or verification row.
- 6\. `can_discover` is true after provisioning and the `SETUP_FEE` grant is a `0.00` `ADMIN_GRANT` row.
- 7\. A suspended or deleted reviewer account is not resurrected by the allowlist.

Controller level: `/auth/otp/request` for an allowlisted number whose SMS fails answers 200 with `delivery_warning`, while a normal number still gets `503 SMS_UNAVAILABLE`.

Discovery level: a provisioned reviewer with default scope sees the seeded band members, and a band it has not opened shows none — the two-way rule still holds.

### 3.7 Operational steps when it ships

- 1\. Set `REVIEW_ACCOUNT_MOBILES` and `REVIEW_ACCOUNT_CODE` in Render (Sites-style secrets, not the repository), redeploy.
- 2\. Set `SEED_DEMO_PROFILES=true` for the review window, `remove` afterwards.
- 3\. Play Console → App content → Review notes: the number, the code, the steps (sign in, discover, open a preview, check out with a test card if billing is live), and a sentence that identity verification and the setup fee are pre-granted for review.
- 4\. Rotate `REVIEW_ACCOUNT_CODE` after each review cycle; the old code dies with it and nothing else changes.
- 5\. The switch-on is `docs/ops/review-account.md`: Render settings, the prove-it check that ends in a real `can_discover: true` from `/auth/me`, and rotation of the code.

### 3.8 Risks, and what stops each

- **A fixed code becomes a backdoor.** Mitigation: allowlist only; both env vars required; every use audited; budget applies; code rotated per cycle.
- **A reviewer number collides with a real member's account.** Mitigation: the allowlist is checked before provisioning, and provisioning refuses an account that already has any payment, profile photo or unlock.
- **The reviewer sees demo profiles and thinks the product is empty.** Mitigation: demo profiles are labelled as demo in their own text, and the review notes say so.
- **Demo profiles leak to real members.** Already handled: `SEED_DEMO_PROFILES=false` or `remove` before launch.
- **The grant makes the reviewer's account look like revenue.** `ADMIN_GRANT` with `0.00` keeps it separable in reconciliation.

## 4. Acceptance criteria

- A fresh device can sign in with the allowlisted number and the configured code, with no SMS.
- That account reaches discovery, a member preview, and a checkout screen without verifying identity or paying.
- Every reviewer sign-in and the one-off provisioning appear in `audit_logs`.
- With either env var unset, nothing about registration, sign-in or discovery changes, and the full suite stays green.
- The Play Console review notes match what the app actually does, step for step.

## 5. Open questions for the client

- 1\. Can they supply one Indian mobile number that receives SMS, for the reviewer to use? If yes, Option A alone is enough and this whole feature is unnecessary.
- 2\. Should the reviewer be able to complete a real payment, or is a fee-waived account acceptable in the review notes? Both stores accept the latter when it is declared.
- 3\. Which bands may the reviewer see — all four, or the lowest band only?
- 4\. Is a production review account acceptable at all, or do they prefer a separate seeded environment? The first is simpler; the second keeps demo data out of production entirely.
