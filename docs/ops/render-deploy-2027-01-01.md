# Render deploy runbook — 1 January 2027

**Short checklist:** `docs/ops/render-deploy-2027-01-01-checklist.md`.

**Why this deploy:** the Render Hobby workspace used its 500 build
minutes for December 2026 (501 used, $0 spend limit, no card on file). Newer
commits failed to deploy, so the live `matrimony-api-2bmy` service runs revision
`f35e0cf`. On 28 December 2026 the client chose to wait for the minutes to reset
on 1 January 2027 instead of raising the plan or spend limit. One successful
deploy then applies all pending API changes.

**What the deploy applies (API and Prisma commits after `f35e0cf`):**

- The review account settings `REVIEW_ACCOUNT_MOBILES` and `REVIEW_ACCOUNT_CODE`
  take effect. The review sign-in path is already in `f35e0cf`; it stays off
  until both values are in the running service (A5).
- `EMAIL_TEMPLATE_ID=networth_matrimony_verification_code` takes effect (A3).
- The `COMMUNITY` list is filled with the religion-scoped sub-caste values, and
  the boot backfill matches profiles saved with only a sub-caste (B3; commits
  `4063d7c`, `b653f47`).
- `community_id` and `sub_caste` stay in step on profile save, biodata import
  and admin profile edit (`4063d7c`, `b653f47`). The mobile app screen part needs
  a new app build, not this deploy.
- The image boot runs `prisma migrate deploy`, then the seed, then the API
  (`Dockerfile` CMD). The B4 state migration is already applied, and the seed
  values match the renamed states.

The checklist that these steps close is
`docs/client/launch-checklist-2026-11-30.md`.

## 1. Before the deploy

1. Check **Render dashboard → Usage**. Confirm the build minutes have reset.
2. Check the `matrimony-api-2bmy` service **Environment** values. The
   dashboard does not list the review values yet (row A5 of
   `docs/client/launch-checklist-2026-11-30.md`), so add them now:
   - `REVIEW_ACCOUNT_MOBILES` = the review number.
   - `REVIEW_ACCOUNT_CODE` = the 6-digit code from the local root `.env`.
   - `EMAIL_TEMPLATE_ID` = `networth_matrimony_verification_code`.
   - `BILLING_PROVIDER` = the chosen route (`RAZORPAY`, `NONE` or `PLAY`).
   - `SEED_DEMO_PROFILES` = `true` for the review window (the value pinned in
     `render.yaml`). Set `remove` to delete the demo profiles before real
     members join; read `docs/ops/demo-profiles.md` first. Any other value
     leaves the database alone. This change also needs the deploy.
   - `REVIEW_ACCOUNT_BANDS` is optional. Empty means all four bands.
3. Confirm `main` on origin has the commits you want: at least `b653f47`.
   The deploy runs the latest commit, so note its short hash now for the
   revision check in section 3.
4. Add or change all values in one save. On Render, saving an environment
   value starts a new deploy. That save is the deploy in section 2. Do not
   change any other environment value while the build runs, so a failed
   deploy cannot start a second build.

## 2. Deploy

1. Save the Environment change from section 1.4. Render starts a build of the
   latest commit. If the values are already set and unchanged, use **Render →
   `matrimony-api-2bmy` → Manual Deploy → Deploy latest commit** instead. Do
   not do both: each one starts its own build. A push that changes API paths
   also starts a deploy. A docs-only push does not, because `render.yaml`
   ignores `**/*.md`.
2. Watch the build log until the deploy is live. If it fails, read the error
   before trying again. An environment change takes effect in the running
   service only after a successful deploy.

## 3. Post-deploy checks, in order

1. Check the health routes:
   - `curl -sS https://matrimony-api-2bmy.onrender.com/api/v1/health/live`
     answers `{"status":"ok"}`.
   - `curl -sS https://matrimony-api-2bmy.onrender.com/api/v1/health/ready`
     answers `status: "ok"`, and `revision` equals the commit you deployed.
     Confirm these report `up`: `database`, `clock`, `clockGuard`,
     `identityVerification`, `identityVerificationSignature`, `sms`, `email`,
     `emailTemplate`, `push`, `payments`, `paymentWebhooks`, `reconciliation`,
     `pushDispatch`, `accountRetention`.
   - `identityVerificationSignature` answers `off` when no 2FA key is set. In
     production a key is set, so it should be `up`.
   - With `BILLING_PROVIDER=NONE` or `PLAY`, `payments` and `paymentWebhooks`
     answer `off`. That is correct for a build that sells nothing
     (`docs/ops/billing-provider.md`).
   - Check the `otpBudget` counts look normal.
   - `curl -sS https://matrimony-api-2bmy.onrender.com/api/v1/health/alerts`
     answers `status: "ok"`. A 503 names the down check among `database`,
     `clock`, `clockGuard`, `reconciliation`, `pushDispatch` and
     `accountRetention`. These checks do not fail readiness, so this route is
     the one that shows them.
2. Check the Render boot log. The `prisma migrate deploy` step and the seed
   must finish with no error before the API starts. Then check the community
   data: the `COMMUNITY` list has the religion-scoped sub-caste values, and
   profiles that had only a sub-caste now have a matching `community_id` (the
   backfill is in `apps/api/prisma/seed.ts` and skips rows already filled).
3. From the operator machine, run this in Git Bash on Windows. Root `.env`
   values do not override exported ones, so pass all three on the same line,
   with the same `REVIEW_ACCOUNT_MOBILES` and `REVIEW_ACCOUNT_CODE` that Render
   runs (`docs/ops/review-account.md`, section 3):
   `DATABASE_URL='<production DATABASE_URL>' REVIEW_ACCOUNT_MOBILES='<review number>' REVIEW_ACCOUNT_CODE='<6-digit code>' npm run review:readiness`.
   If it fails with "Can't reach database server", use the DNS workaround in
   section D of the checklist.
4. Sign in with the review number and code. A fresh number answers
   `{ verified: true, registration_required: true }`; an existing account
   answers tokens. Complete registration if asked, then confirm the account
   reaches discovery (`can_discover: true`). Confirm identity verification and
   the setup fee are granted on first sign-in.
5. Send one email OTP from the app. Confirm it arrives with subject "Your
   Networth Matrimony verification code" and the drafted body
   (`docs/ops/email-otp-template.md`).
6. In the app, open the profile edit screen and the Community picker. Confirm
   it offers the list for the chosen religion. Save a value, then check both
   `community_id` and `sub_caste` are stored.
7. In the admin console, open **Members**, open the member, then open
   **Profile** (`/users/<id>/profile`). In **Community and beliefs**, edit only
   **Religion** and leave **Sub-caste** as it is. Give a reason and save. If the
   community fits the new religion, both fields stay. If it does not fit, both
   clear (`b653f47`).
8. Check a profile state shows `Odisha`, `Puducherry` and the merged
   `Dadra & Nagar Haveli and Daman & Diu` row.
9. If the real Razorpay payment test is due, run it now: a member session
   exists once the review account works. Use
   `docs/ops/webhook-reconciliation.md`.
10. Open the admin console **System status** page (`/status`; the
    `system:read` permission is needed, Super Admin has it by default). It must
    show the same up states as step 1.
11. If the keep-alive Worker is deployed later: from `infra/keep-alive-worker/`,
    run `npx wrangler deploy`, then `npx wrangler secret put KEEP_ALIVE_UNTIL`
    with a date after the review window. Then check the Worker logs and that
    `/api/v1/health/ready` answers with no 30 to 60 second wake delay
    (`docs/ops/keep-alive.md`).
12. Fill `docs/client/play-review-notes.md` with the number and code, then
    paste it into Play Console → Monitor and improve → Policy and programs →
    App content → Sign-in details (`docs/ops/play-console-account-setup.md`).
    This step is blocked until the review number and code are chosen and the
    Play Console account exists (A6).
13. Update the live revision in the docs. Change `f35e0cf` to the new short
    hash in the header of `docs/client/launch-checklist-2026-11-30.md` and in
    `docs/ops/email-otp-template.md`. Then run
    `npm run report:build -- --last-code` to refresh
    `docs/reports/PROJECT_STATUS_TILL_NOW.md`. These are docs-only changes, so
    commit them with the docs-only check.

## 4. If a check fails

If readiness is down or sign-in breaks, roll back in
**Render → `matrimony-api-2bmy` → Deploys** to revision `f35e0cf`. The
environment values and the seeded data stay as they are. Then find the cause
before you deploy again.
