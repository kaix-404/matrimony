# A4 — MSG91 dashboard checks for the SMS OTP

These are the checks for A4 in `docs/client/launch-checklist-2026-11-30.md`.

**Status: closed on 30 December 2026.** The client said on 26 December 2026
that the test SMS of 23 December did not arrive on the handset; MSG91 had
accepted that send. On 30 December 2026 a new real OTP request reached the
handset with the code in the right place. A delivered SMS proves the sender,
the DLT template and the `var1` mapping. Keep sections 2 and 3 for reference
or an optional log check.

The API sends codes through MSG91's Flow API with:

- `flow_id` = `SMS_TEMPLATE_ID` (the MSG91 template id, not the DLT template id)
- `sender` = `SMS_SENDER_ID`
- `recipients[].mobiles` = `91` + the 10-digit number
- `recipients[].var1` = the code (`SMS_OTP_TEMPLATE_VAR` is set to `var1`)

## 1. Use the right account

Log in to the MSG91 account that issued `SMS_PROVIDER_API_KEY`. On 31 October
the dashboard showed 49 credits while the API balance read 0. Make sure you are
in the same account, or a sub-account that holds the sender.

## 2. Delivery report for the 23 December test send

1. Open **SMS → Logs** (older docs call it Reports). Set the date range to
   23 December 2026. Search by the review mobile number with country code `91`,
   or by the Request ID if you have it.
2. Read the colour: **Blue = Delivered**, **Red = Failed**, **Yellow =
   Pending**.
3. Click the entry to open the detailed report. Write down: Request ID (24
   characters), status and delivery time, sender ID, DLT Template ID, failure
   reason or error code, and the content sent (is the code there, or is the
   slot empty?).
4. If the entry is older than the log window, use **Reports → Export Logs**
   with the same date and number. Add these fields: Status, Request ID, Mobile
   Number, Failure Reason, Sender ID, DLT Template ID.
5. Check the fields:
   - Sender ID must equal `SMS_SENDER_ID` on Render.
   - DLT Template ID must be `1777179329093572727`.
6. Read the result:
   - **Delivered (blue):** MSG91 and the operator accepted it. The fault is on
     the handset side. Check the SIM, signal, spam folder and DND status, then
     send a new test.
   - **Failed (red):** the failure reason names the cause. Common causes: DLT
     template mismatch, wrong sender ID, wrong PE ID, invalid template
     variables, or a DND block.
   - **Pending (yellow) for more than a few minutes:** the operator did not
     deliver it. Treat it as not delivered.
   - **No entry at all:** the send never reached this account. Check that the
     authkey belongs to this account.

## 3. Approved DLT template and the `var1` mapping

1. Open **SMS → Templates**. Find the template whose Template ID equals the
   production `SMS_TEMPLATE_ID`.
2. Check the status is **Verified by DLT** (or Approved).
3. Check inside the template:
   - DLT Template ID = `1777179329093572727`.
   - PE ID = `SMS_DLT_ENTITY_ID`.
   - Sender ID = `SMS_SENDER_ID`.
   - The message body matches the DLT-approved text.
4. Check the variable list and the body. The code slot must use the variable
   named `var1`, in lowercase and with exact spelling. The Flow API key is
   case-sensitive: `var1`, `Var1` and `VAR1` are different. The braces or `##`
   marks around it in the body do not matter; the variable name does.
5. Compare with the Render values: `SMS_OTP_TEMPLATE_VAR` must be `var1`,
   `SMS_TEMPLATE_ID` must equal this template id, and `SMS_SENDER_ID` must
   equal the template sender id. Do not paste secret values into chat or docs.
6. If the template uses another name, or has the code in a second variable, fix
   the template on MSG91 (or fix the Render value) so both say `var1`. If the
   Render value changes, redeploy the API after 1 January (see
   `docs/ops/render-deploy-2027-01-01.md`).

## 4. Recheck a send

Use these steps if a later send is in question.

1. Send one OTP from the app to the test number.
2. Check **SMS → Logs** again for the new Request ID. It must turn **Blue =
   Delivered** with a delivery time.
3. Check
   `https://matrimony-api-2bmy.onrender.com/api/v1/health/ready` and note the
   `otpBudget` counts: attempts, sends, undelivered.
4. Confirm the SMS on the handset shows the code in the right place.
5. Update the A4 row in `docs/client/launch-checklist-2026-11-30.md` with the
   result.
