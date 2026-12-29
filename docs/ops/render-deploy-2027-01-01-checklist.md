# Short checklist — 1 January 2027 Render deploy

Use this with the full runbook: `docs/ops/render-deploy-2027-01-01.md`.

## Before deploy

- [ ] Render → Usage: build minutes have reset.
- [ ] `matrimony-api-2bmy` environment values are right:
  - `REVIEW_ACCOUNT_MOBILES`
  - `REVIEW_ACCOUNT_CODE` (6 digits)
  - `EMAIL_TEMPLATE_ID` = `networth_matrimony_verification_code`
  - `BILLING_PROVIDER` = chosen route (`RAZORPAY`, `NONE` or `PLAY`)
  - `SEED_DEMO_PROFILES` = `true` for the review window
- [ ] `main` has at least `e6a1847`.
- [ ] No other env value changes during the build.

## Deploy

- [ ] Render → `matrimony-api-2bmy` → Manual Deploy → Deploy latest commit.
- [ ] Build log shows the deploy is live.
- [ ] Boot log shows `prisma migrate deploy` and the seed finished with no error.

## After deploy

- [ ] `/api/v1/health/live` answers `{"status":"ok"}`.
- [ ] `/api/v1/health/ready`:
  - `status: "ok"` and `revision` equals the deployed commit.
  - All checks are `up`. `identityVerificationSignature` should be `up` in
    production. `payments` and `paymentWebhooks` are `off` only for `NONE` or
    `PLAY`.
  - `otpBudget` counts look normal.
- [ ] `/api/v1/health/alerts` answers `status: "ok"`.
- [ ] `COMMUNITY` list has the religion-scoped values, and old profiles have a
      matching `community_id`.
- [ ] `npm run review:readiness` passes, with the production `DATABASE_URL` and
      the Render review values set in the shell.
- [ ] Review sign-in works: `verified: true`, `can_discover: true`, identity and
      setup fee granted.
- [ ] Email OTP arrives with subject "Your Networth Matrimony verification code".
- [ ] App Community picker offers the list for the religion and stores both
      fields.
- [ ] Admin profile edit: a religion-only change keeps or clears both fields
      correctly.
- [ ] State names show the renamed rows.
- [ ] Razorpay real payment test (if due).
- [ ] Admin console **System status** page agrees with `/health/ready`.
- [ ] SMS OTP retest and MSG91 checks (A4,
      `docs/ops/sms-a4-msg91-checks.md`).
- [ ] `docs/client/play-review-notes.md` is filled and pasted into Play Console →
      Monitor and improve → Policy and programs → App content → Sign-in details.
- [ ] If the keep-alive Worker is deployed: from `infra/keep-alive-worker/`, run
      `npx wrangler deploy` and `npx wrangler secret put KEEP_ALIVE_UNTIL`.

## If a check fails

- [ ] Roll back in Render → `matrimony-api-2bmy` → Deploys to `f35e0cf`. Find
      the cause before deploying again.
