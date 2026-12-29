# Play Console account setup (A6)

This covers A6 in `docs/client/launch-checklist-2026-11-30.md`. On 28 December
2026 the client confirmed the Play Console account is not created yet.

The account owner stays the client. We get access as a user, never the password.

## 1. Choose the account type

|                  | Organisation account                                              | Personal account                                                                             |
| ---------------- | ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Needs            | A legal entity and a D-U-N-S number                               | An individual Google account                                                                 |
| Closed-test gate | None                                                              | A closed test with 12 testers opted in for 14 consecutive days before production access (B7) |
| Recovery holder  | The organisation (a named person should hold it)                  | The individual owner                                                                         |
| Best when        | The entity details are ready and launch can wait for verification | Launch must start now and a 12-person test group is available                                |

Pick an organisation account if the entity details are ready. It avoids the
closed-test gate. Pick a personal account only if launch must start before the
entity details are ready; then plan for the 12-tester, 14-day gate and collect
the tester names and Google accounts (B7).

The client decides the type and names the person who holds the owner account
and its recovery details (2FA and backup codes).

## 2. Who does what

**Client (account owner):**

1. Create the Play Console account and pay the one-time $25 registration fee.
2. Complete identity checks and accept the developer agreement.
3. Keep the owner account and recovery details. Do not share the password.
4. Create the app entry in Play Console, or invite us first so we can do it.
5. Invite our team as a user with release-manager access (section 3).
6. Fill the Sign-in details declaration with the review notes (section 4).
7. Fill the Data safety and content-rating answers from
   `docs/ops/store-submission-requirements.md` and `docs/ops/play-console-listing.md`.
8. Approve the release and submit it, unless you ask us to do it with the
   release-manager role.

**Us:**

1. Send the Google account email that should get the invite.
2. Prepare the signed AAB and upload it to a testing track (blocked until the
   upload keystore settings exist).
3. Set the review account on Render, run `npm run review:readiness` with the
   production `DATABASE_URL` and the Render review values set in the shell, and
   give you the filled review notes (`docs/ops/review-account.md`).
4. Tell you when it is time to rotate the review code.

## 3. Give us release-manager access

1. Sign in at https://play.google.com/console with the owner account.
2. If the app does not exist yet: **All apps → Create app**. Use the name
   **Networth Matrimony**, default language English (India), type **App**, and
   **Free**. The package name `com.networth.matrimony` is read from the first
   AAB upload; it is not typed here.
3. Open **Users and permissions** in the main navigation menu, then click
   **Invite user**.
4. Enter the Google account email our team gave you. Do not use a shared
   account.
5. In the **App permissions** section, select this app. If the app does not
   exist yet, send the invite after you create it.
6. Tick these permissions in **App permissions**:
   - **Release apps to testing tracks** — upload builds to testing tracks and
     prepare releases.
   - **Release to production, exclude devices, and use Play App Signing** — only
     if we should also submit the production release.
   - **View app information (read-only)** and **Manage policy declarations** —
     only if we should fill App content for you.
7. Click **Invite user**. We accept it from our own Google account.
8. Keep the owner account as the account owner, for payments, agreements,
   developer profile and account recovery. Do not make our user an admin
   unless you want us to manage permissions.

## 4. Fill the Sign-in details declaration with the review notes

Do this after the review account works on production (`docs/ops/review-account.md`)
and after `npm run review:readiness` passes.

1. Get the review mobile number (`REVIEW_ACCOUNT_MOBILES`) and the 6-digit code
   (`REVIEW_ACCOUNT_CODE`) from the Render `matrimony-api-2bmy` service
   environment. Do not put them in the repository or in chat.
2. Open `docs/client/play-review-notes.md`. Fill the two blanks in the paste
   block with the number and code. Choose the step 6 wording for the build's
   `BILLING_PROVIDER`:
   - `RAZORPAY`: keep step 6 as written.
   - `PLAY`: keep step 6 only if the products exist and the reviewer can buy
     them.
   - `NONE`: leave step 6 out and say the build does not disclose contact
     details.
3. In Play Console open the app → **Monitor and improve → Policy and programs
   → App content**. Find **Sign-in details**.
4. Click **Start declaration** (or **Manage** if instructions already exist),
   then **+ Add new instructions**. Paste the filled block from
   `docs/client/play-review-notes.md`.
5. If Play shows an **Any other instructions** field, write that the app uses a
   one-time code, no SMS is sent to the review number, and the reviewer types
   the code above instead. Click **Save your changes**.
6. For each review cycle: change `REVIEW_ACCOUNT_CODE` on Render, redeploy,
   update the Sign-in details instructions with the new code, and run
   `npm run review:readiness`.
   Notes with an old code fail review.
7. After the review ends, switch the review path off and clean up the reviewer
   account (`docs/ops/review-account.md`, section 5).
