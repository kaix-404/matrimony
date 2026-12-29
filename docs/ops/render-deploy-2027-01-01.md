# Render deploy runbook — 1 January 2027

**Why this deploy:** the Render Hobby workspace used its 500 build
minutes for December 2026 (501 used, $0 spend limit, no card on file). Newer
commits failed to deploy, so the live `matrimony-api` runs revision `f35e0cf`.
On 28 December 2026 the client chose to wait for the minutes to reset on
1 January 2027 instead of raising the plan or spend limit. One successful
deploy then applies all pending API changes.

**What goes live in this deploy (commits after `f35e0cf`, at least through
`adb29e6`):**

- The review account path and its settings (A5).
- The approved email template `networth_matrimony_verification_code` (A3).
- The `COMMUNITY` list filled with the religion-scoped sub-caste values, and
  the backfill that matches profiles saved with only a sub-caste (B3).
- Keeping `community_id` and `sub_caste` in step on religion-only saves, in the
  app, the API profile save and the admin profile edit (`b653f47`).
- The renamed state labels (B4 — migration already applied; seed values match).

The checklist that these steps close is
`docs/client/launch-checklist-2026-11-30.md`.

## 1. Before the deploy

1. Check **Render dashboard → Usage**. Confirm the build minutes have reset.
2. Check the `matrimony-api` **Environment** values:
   - `REVIEW_ACCOUNT_MOBILES` = the review number.
   - `REVIEW_ACCOUNT_CODE` = the 6-digit code from the local root `.env`.
   - `EMAIL_TEMPLATE_ID` = `networth_matrimony_verification_code`.
   - `BILLING_PROVIDER` = the chosen route (`RAZORPAY`, `NONE` or `PLAY`).
   - `SEED_DEMO_PROFILES` = leave as it is for review, or set to `remove` to
     turn demo profiles off. Read `docs/ops/demo-profiles.md` first. This
     change also needs the deploy.
3. Confirm `main` on origin has the commits you want: at least `adb29e6`.
4. Do not change any other environment value during the build, so a failed
   deploy cannot start a second build.

## 2. Deploy

1. In **Render → `matrimony-api` → Manual Deploy**, choose **Deploy latest
   commit**. A push to `main` also starts a deploy.
2. Watch the build log until the deploy is live. If it fails, read the error
   before trying again. An environment change takes effect in the running
   service only after a successful deploy.

## 3. Post-deploy checks, in order

1. Check liveness and readiness:
   - `curl -sS https://matrimony-api-2bmy.onrender.com/api/v1/health`
   - `curl -sS https://matrimony-api-2bmy.onrender.com/api/v1/health/ready`
   - Confirm these report up: `database`, `clock`, `identityVerification`,
     `SMS`, `email`, `emailTemplate`, `push`, `payments`, `paymentWebhooks`,
     `reconciliation`, `pushDispatch`, `accountRetention`.
   - With `BILLING_PROVIDER=NONE` or `PLAY`, `payments` answers `off`. That is
     correct for a build that sells nothing (`docs/ops/billing-provider.md`).
   - Check the `otpBudget` counts look normal.
2. Check the community seed and backfill are live: the `COMMUNITY` list has
   the religion-scoped sub-caste values, and profiles that had only a sub-caste
   now have a matching `community_id`.
3. From the operator machine, run `npm run review:readiness`. If it fails with
   "Can't reach database server", use the DNS workaround in section D of the
   checklist.
4. Sign in with the review number and code. Confirm the API answers
   `{verified:true}` and the account reaches discovery. Confirm the identity
   verification and the setup fee are granted on first sign-in.
5. Send one email OTP from the app. Confirm it arrives with subject "Your
   Networth Matrimony verification code" and the drafted body
   (`docs/ops/email-otp-template.md`).
6. In the app, open the profile edit screen and the Community picker. Confirm
   it offers the list for the chosen religion. Save a value, then check both
   `community_id` and `sub_caste` are stored.
7. In the admin console, edit only the religion on a profile. If the community
   fits the new religion, both fields stay. If it does not fit, both clear
   (`b653f47`).
8. Check a profile state shows `Odisha`, `Puducherry` and the merged
   `Dadra & Nagar Haveli and Daman & Diu` row.
9. If the real Razorpay payment test is due, run it now: a member session
   exists once the review account works. Use `docs/ops/webhook-reconciliation.md`.
10. Open the admin console **System status** page. It must show the same up
    states as step 1.
11. Send one SMS OTP again for A4, after you check the MSG91 delivery report
    and the template `var1` mapping (`docs/ops/sms-a4-msg91-checks.md`).
12. If the keep-alive Worker is deployed later: run
    `npx wrangler secret put KEEP_ALIVE_UNTIL` with a date after the review
    window. Then check the Worker logs and that `/health/ready` answers with no
    30 to 60 second wake delay (`docs/ops/keep-alive.md`).
13. Fill `docs/client/play-review-notes.md` with the number and code, then
    paste it into Play Console → App content → App access.

## 4. If a check fails

If readiness is down or sign-in breaks, roll back in **Render → Deploys** to
revision `f35e0cf`. Then find the cause before you deploy again.
