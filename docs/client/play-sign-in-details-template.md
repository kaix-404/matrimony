# Play Console Sign-in details — paste template

This is the ready-to-paste copy of
`docs/client/play-review-notes.md`. Fill the two slots with values from Render,
then paste into Play Console → **Monitor and improve** → **Policy and programs**
→ **App content** → **Sign-in details**. Do not save the filled values in the
repository or in chat.

- `<REVIEWER_NUMBER>` = `REVIEW_ACCOUNT_MOBILES` on the `matrimony-api-2bmy`
  service (10-digit Indian number).
- `<REVIEW_CODE>` = `REVIEW_ACCOUNT_CODE` on the same service (exactly 6 digits).

## Instructions field

Paste everything between the lines, with the two slots filled.

---

The app requires sign-in. Use the review account below; do not register a new number.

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

---

## Any other instructions field

> The app uses a one-time code for sign-in. No SMS is sent to the review number.
> Type the verification code given above instead.

## Build note

The block above matches the `RAZORPAY` build. For `NONE`, remove step 6 and say
the build does not disclose contact details. For `PLAY`, keep step 6 only if the
Play products exist and the reviewer can buy them.

Rotate the code each review cycle, update the Sign-in details text with the new
code, and run `npm run review:readiness` before submitting. See
`docs/client/play-review-notes.md` and `docs/ops/review-account.md`.
