# Message to the client — open items

**What this is:** a short message to send to the client on 30 December 2026. It lists the four items that need a client answer or action. Details for each item are in `docs/client/launch-checklist-2026-11-30.md` and the linked runbooks. The Render deploy on 1 January 2027 is ours and needs no action from the client.

## The message to send

Hello,

We are getting ready for launch. Here are the four things we need from you now.

1. **Google Play account (A6).** We cannot submit the app until the Play Console account exists.
   - Tell us which account type you want: **organisation** or **personal**.
   - Create the owner Google account, and send us its email address.
   - Send us the email address to invite as release manager.
   - Tell us who will hold the recovery details for the account.
   - Note: a personal account needs a closed test with 12 testers for 14 days before the app can go to production. An organisation account does not need this test.
   - Steps for you: `docs/ops/play-console-account-setup.md`.

2. **Test SMS did not arrive (A4).** The test SMS on 23 December did not reach the handset.
   - We will check the MSG91 dashboard: the delivery report for that send, and the approved template's variable mapping.
   - You check the handset: confirm the number is correct, and check that DND (Do Not Disturb) is off for that number.
   - When you confirm, we send one more test SMS to that number.

3. **Cashfree production checks (A2).** The sandbox flow works. These items are still open.
   - Send the production key (the client id and secret from the Cashfree production dashboard) when Cashfree approves production. We then add it and the whitelist, switch the environment to production, and register the webhook in the production dashboard.
   - We need a fixed outbound address for the Render API service, such as a proxy or a dedicated IP. Cashfree must whitelist that address, and Render's shared addresses can change. Please decide how you want to provide this address.
   - After both are set, we run one real check on a real handset.

4. **Legal page details (A8).** The Privacy Policy and Terms of Service are drafts with yellow placeholders. We need:
   - legal entity name
   - registered address
   - GST number
   - effective date
   - grievance officer's name, email address and postal address

   When you send these, we fill them in, and then a lawyer reviews both pages.

Thank you. We will deploy the API on 1 January 2027, when the free Render build minutes reset. We will tell you when it is done.

## Notes for us (do not send)

- A6: send the owner Google email and team invite email to `docs/ops/play-console-account-setup.md` steps. The client must pick the type first.
- A4: our checks are in `docs/ops/sms-a4-msg91-checks.md`. The approved DLT template id is `1777179329093572727`.
- A2: the API supports `CASHFREE_PROXY_URL`. Set it with the proxy address, and whitelist the same address in Cashfree.
- A8: the drafts are `landing/privacy.html` and `landing/terms.html`. Details and the full list are in `docs/client/legal-review-brief.md`.
- After the 1 January deploy: finish A5 (review settings on Render), run `npm run review:readiness`, and paste `docs/client/play-sign-in-details-template.md` into Play Console.
