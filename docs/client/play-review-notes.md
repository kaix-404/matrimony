# Play Console — App access instructions

**What this is:** the text that goes in Play Console → **Monitor and improve**
→ **Policy and programs** → **App content** → **Sign-in details**, for the
reviewer path in `docs/plan/reviewer-access.md` and its switch-on in
`docs/ops/review-account.md`. A ready-to-paste copy with clear slots is
`docs/client/play-sign-in-details-template.md`. The number and the code are
blanks here on purpose: the values live in Render's environment and in the
review notes, never in the repository, and they change every review cycle.

**In the console:** on the **App content** page, find **Sign-in details**. Click
**Start declaration** (or **Manage** if instructions already exist), then click
**+ Add new instructions**. Fill the two blanks in the block below and paste it
into the instructions field. Play allows up to five sets of instructions. If
Play shows an **Any other instructions** field for extra login notes, write
that the app uses a one-time code, no SMS is sent to the review number, and the
reviewer types the code above instead. Click **Save your changes**.

## The text to paste

Everything between the markers, with two values filled in.

<!-- paste from here -->

The app requires sign-in. Use the review account below; do not register a new
number.

Mobile number: `<REVIEWER_NUMBER>`
Verification code: `<REVIEW_CODE>`

1. Launch the app and tap **Sign in**. Enter the mobile number above and tap
   **Send code**. No SMS is sent to this number — the code above is the one to
   enter.
2. Tap **Verify**.
3. The next screen asks **What is your family net worth?** Choose any band and
   tap **Continue**. Any of the four works, and the choice is not editable later.
4. On **Set up your matrimony profile**, fill first name, date of birth and
   gender — the only required fields — then **Continue**, then **Continue** again
   on **Review your details**.
5. You land on the discovery feed. Identity verification and the ₹17.70 account
   setup fee are already granted for this account, so neither is requested.
6. Tap any profile to open its preview. **Unlock contact** on that screen starts
   the contact-unlock purchase; the payment sheet is the last step we could not
   pre-grant, and it opens without any further sign-in.

Leave step 6 out of the paste text if the submitted build is not `RAZORPAY`. A
`PLAY` build can complete the purchase through Google's own sheet, but only once
its products exist in Play Console and the reviewer's account can buy them — if
that is not true of the build being submitted, say that this build does not
disclose contact details rather than sending the reviewer to a sheet that cannot
open. A `BILLING_PROVIDER=NONE` build answers `503` on that button for the same
reason.

<!-- paste to here -->

If Play asks for a separate account for any feature, the answer is that there is
one account and step 1 is the only credential.

## Filling the blanks

- `<REVIEWER_NUMBER>` — `REVIEW_ACCOUNT_MOBILES` on the `matrimony-api-2bmy` service,
  one 10-digit Indian number.
- `<REVIEW_CODE>` — `REVIEW_ACCOUNT_CODE` on the same service; it must be exactly 6 digits, because the app's code field accepts only six.
- Both settings must be non-empty for the path to work at all; one alone leaves
  it closed and the reviewer is stuck at the code screen.
- Rotate the code for every cycle and update the Sign-in details instructions in the same
  cycle. A submission whose notes carry the previous code is a rejected review.
- The reviewer account is created by the first sign-in, so the number does not
  need an account before submission — but the bands do need something in them.
  Run `npm run review:readiness` before submitting: it fails on a band with no
  current price or no approved profile, which is the one failure mode that looks
  like a broken app rather than a configuration mistake.

## Two things the reviewer will notice

- **The first request can be slow.** The API runs on a free Render instance that
  sleeps when idle, so the first tap after a quiet night can take 30–60 seconds.
  The keep-alive decision is A10 in `docs/client/launch-checklist-2026-11-30.md`;
  until it is paid for, warm the service immediately before submitting by
  requesting a code for the reviewer number.
- **The unlock is a real payment.** A `RAZORPAY` build has live payment keys and
  no test card, so step 6 reaches the payment sheet but completing it spends real
  money. That is the item Play's own billing policy decides (A1); if the app
  ships with Play Billing, add the review account as a licence tester, which makes
  the purchase free and lets the reviewer see a revealed contact. If it ships as
  `NONE`, there is no unlock to demonstrate — that is why the Sign-in details text must
  say so, and why the listing cannot promise contact disclosure.
