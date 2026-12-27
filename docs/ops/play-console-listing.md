# Play Console submission copy — Networth Matrimony

**Applies to:** `com.networth.matrimony`, versionCode 1220 (`matrimony-1220.aab`, workflow run 220)
**Derived from:** the app and API as they stand in this repository, not from a template. Every
answer below is traceable to `apps/api/prisma/schema.prisma`, the screens in `apps/mobile/src/app`,
the shared contracts in `packages/shared/src/contracts`, and `apps/mobile/package.json`.

Anything marked **TODO** needs a decision or a value from the client. Nothing here is invented:
where the repository has no support address, privacy-policy URL or demo account, the field says so.

**One copy per build.** A `RAZORPAY` build sells through Razorpay's sheet, a `NONE`
build sells nothing, and a `PLAY` build buys through Google's own sheet with the
purchase verified server-side (`docs/ops/billing-provider.md`). The answers below describe the `RAZORPAY`
build, and every place a `NONE` or `PLAY` build answers differently says so:
Play's form has to match the build that is uploaded, not the app in general.

## What the app actually collects

| Source                                         | Data                                                                                                                                                                                                                 |
| ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Registration (`auth.tsx`, `register.tsx`)      | Mobile number (login identity), one-time code, chosen net-worth band                                                                                                                                                 |
| Profile (`onboarding.tsx`, `profile-edit.tsx`) | First/last name, gender, date of birth, height, marital status, religion, sub-caste, mother tongue, city/state/district, education, profession, income, family, horoscope, lifestyle, interests, "about me"          |
| Photos (`photos.tsx`)                          | Profile photographs, uploaded to object storage, moderated before display                                                                                                                                            |
| Identity (`verification.tsx`)                  | Aadhaar check through Cashfree Secure ID → DigiLocker. Stored: provider reference, last four digits, name and birth year as printed on the ID, consent record. For the manual fallback, the uploaded document copy   |
| Payments (`checkout.tsx`, `setup-fee.tsx`)     | A `RAZORPAY` build only: Razorpay order and payment ids, amount, GST, status. No card, UPI or bank credentials ever reach this app or its API. A `NONE` or `PLAY` build takes no payment, so this row does not apply |
| Device (`push.ts`)                             | The device push token only — FCM on Android, APNs on iOS. The API accepts an optional device id but this app never sends one                                                                                         |
| Safety (`report.tsx`, `blocks.tsx`)            | Reports filed, blocks, shortlists                                                                                                                                                                                    |

Not collected, and confirmed absent from the code: device location (no `expo-location`; city and
state are typed by the member), camera and microphone (no camera capture, no audio APIs), contacts,
SMS or call logs, calendar, health data, installed-app lists, advertising ID, analytics or
crash-reporting SDKs.

## Data safety — answers

**Data collection and security**

- Does the app collect or share required user data types? **Yes**
- Is all collected data encrypted in transit? **Yes** in the production build: the API and the
  storage presigned URLs are HTTPS. The development fallback is a localhost `http` URL and never
  ships
- Do you provide a way to request data deletion? **Yes** — in-app `delete-account.tsx` plus the
  export/erasure request screen (`data-request.tsx`). The web URL Play asks for is
  `https://networthmatrimony.com/delete-account` (`landing/delete-account.html`), which
  answers on the live site (checked 17 December 2026).
- Independent security review: **No**
- Committed to the Play Families policy: **No** — the app is for adults

**Which build these answers describe.** They describe a `RAZORPAY` build, the only
one that can sell today. With `BILLING_PROVIDER=NONE` nothing is bought, so
**Financial info → Purchase history** is neither collected nor shared, nothing is
sent to Razorpay, and the content-rating answer for digital purchases is **no**.
A `PLAY` build answers the same as `RAZORPAY` on this row: Google processes the
payment, so what we hold is a purchase token and Play's order id, and no card,
UPI or bank credential reaches us. Every other row is identical in all three
builds.

**Data types**

| Play data type                              | Collected       | Shared          | Optional | Purpose                                         | Notes                                                                                                                                                                                                                                                     |
| ------------------------------------------- | --------------- | --------------- | -------- | ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Personal info → Name                        | Yes             | No              | No       | App functionality, Account management           | No name is shown to another member before a paid unlock: `HIDDEN_BEFORE_PAYMENT` lists `first_name`, `last_name` and `name`                                                                                                                               |
| Personal info → Phone number                | Yes             | No              | No       | App functionality, Account management, Security | Login identity, and the contact detail disclosed after an unlock. Codes are texted through MSG91 as a processor; when a message cannot be sent the endpoint fails closed with `503 SMS_UNAVAILABLE` rather than returning a code                          |
| Personal info → Email                       | Yes             | No              | Yes      | Account management                              | Added and changed from Settings after an emailed code; delivery goes through MSG91 as a processor                                                                                                                                                         |
| Personal info → Address                     | Yes             | No              | Yes      | App functionality                               | State, district and city as typed by the member; there is no device location collection                                                                                                                                                                   |
| Personal info → Race and ethnicity          | Yes             | No              | Yes      | App functionality                               | Religion, community and sub-caste, because matching is by community in this market                                                                                                                                                                        |
| Personal info → Other info                  | Yes             | No              | Yes      | App functionality                               | Date of birth, gender, marital status, height, education, profession, income band, family details, horoscope                                                                                                                                              |
| Photos and videos → Photos                  | Yes             | No              | Yes      | App functionality                               | Moderated; only approved photos are visible to anyone                                                                                                                                                                                                     |
| Financial info → Purchase history           | `RAZORPAY` only | `RAZORPAY` only | No       | App functionality                               | Razorpay receives the order, our payment id as the receipt, and order notes carrying the unlocked profile's id and first name. No instrument data reaches us. A `NONE` or `PLAY` build buys nothing, so this row is not collected or shared at all        |
| Government IDs                              | Yes             | Yes             | No       | App functionality, Security, Compliance         | Aadhaar via Cashfree Secure ID / DigiLocker. The full number is never stored; last four digits and the provider reference are. The manual fallback keeps an uploaded copy until the account is erased. Shared with Cashfree as the verification processor |
| App activity → Other user-generated content | Yes             | No              | Yes      | App functionality, Security                     | Profile text, "about me", reports and blocks used for moderation                                                                                                                                                                                          |
| Device or other IDs                         | Yes             | Yes             | No       | App functionality                               | FCM registration token on Android, APNs token on iOS; delivery runs through Firebase                                                                                                                                                                      |

**Not declared, because the app does not collect them:** precise or approximate location, financial
account numbers, health and fitness, messages (there is no in-app chat — no message or conversation
table exists in the schema; contact details are disclosed after an unlock and the conversation
happens off-platform), contacts, calendar, web browsing history, installed apps, crash logs,
diagnostics, advertising or tracking identifiers.

**Deletion and retention:** account deletion anonymises PII and starts the erasure deadline; payment
records are retained as required for tax and dispute handling. Aadhaar document copies are erased
with the account.

### How these answers were checked

The first draft was written from the data model and then checked against what the code sends. Three
rows were wrong and are corrected above:

- **Device identifiers.** `packages/shared/src/contracts/devices.ts` allows an optional `device_id`,
  but `apps/mobile/src/lib/push.ts` registers only `{ token, platform }`. The app sends no device
  identifier, so the row no longer claims one.
- **Phone number.** An earlier draft said no SMS provider was involved. It is: `AuthController.requestOtp`
  texts the code through `SmsGateway` (MSG91 Flow) and, when it cannot, fails closed with
  `503 SMS_UNAVAILABLE` in production instead of echoing a code. The number does leave the API for
  delivery, with MSG91 as the processor.
- **Name.** The draft said the surname is withheld. In fact no name at all is shown before a paid
  unlock — `packages/shared/src/contracts/profile.ts` hides `first_name` and `last_name` in
  `HIDDEN_BEFORE_PAYMENT`.

Also verified while checking: no `Message`/`Conversation` model exists; the email gateway is MSG91;
Razorpay order notes carry the target profile's id and first name (`payments.service.ts`), which is
why the purchase-history row is marked as shared; and `http://` appears in the mobile source only in
a test fixture and the localhost development default.

## Store listing

**App name (30 max):** `Networth Matrimony`

**Short description (80 max):**
`Verified matrimony profiles, matched within your net-worth band.` (64 characters)

**Full description:**

```
Networth Matrimony is a matrimony app for families who want the introductions to start from a
shared understanding of standing, not from a directory of strangers.

Every member verifies their identity before they can be discovered. Verification runs through
DigiLocker, so the Aadhaar number is asserted and never stored — only the fact that the check
passed, the last four digits for confirmation, and the consent you gave.

Members choose a net-worth band when they register. Discovery works inside the bands you select,
and only for members who have selected yours: both sides opt in, so no profile is shown to a band
it did not open itself. The band cannot be changed afterwards, by the member or by the app.

Profiles carry what a matrimony introduction actually needs — family, education, profession,
community, horoscope, lifestyle, photographs — and photographs are reviewed by a moderator before
anyone sees them.

Contact details are disclosed one profile at a time, for 24 hours, after a small payment. There is
no subscription and no auto-renewal. Prices, including GST, are shown in the app before checkout.

Safety is built in rather than bolted on: report a profile, block a member, and your shortlist and
blocks stay private. Account deletion and a data export request are both in Settings.

We are an introduction service. We do not verify income claims or family circumstances, and we do
not arrange, negotiate or take part in any marriage.
```

**Then make the payment paragraph true for the build.** The paragraph above is a
`RAZORPAY` build's. A `PLAY` build's differs in one way that matters to a review:
the payment happens inside Google's own sheet, so say that the unlock is bought
through Google Play rather than naming a gateway. A `NONE` build completes no
charge at all — every unlock attempt fails closed with a `503` — so replace the
paragraph with the sentence that is true: "Profiles and photographs are free to
browse. Contact details are not disclosed, because this build does not sell
them." Do not promise a price, a checkout or a 24-hour unlock anywhere in a
listing for that build, because none of it can happen.

**Category:** Dating (Play's closest match; Lifestyle is the alternative if the client prefers)
**Tags:** matrimony, marriage, verified profiles, Indian families
**Contact email:** `founder@networthmatrimony.com` — one person monitors this inbox and replies within 1 working day (client answer, 26 December 2026)
**Website:** `https://networthmatrimony.com`
**Privacy policy URL:** `https://networthmatrimony.com/privacy` — live since 17 December 2026; draft until the placeholders are filled and reviewed
**Terms of Service URL:** `https://networthmatrimony.com/terms` — live since 17 December 2026; same draft status

**Graphics:** the icon set is replaced with coral NM branding in `apps/mobile/assets/`: `icon.png`
(1024×1024 RGB app icon), `android-icon-foreground.png` (512×512 transparent), `android-icon-background.png`
(512×512 opaque gradient), `android-icon-monochrome.png` (432×432 transparent), `favicon.png` (48×48)
and `splash-icon.png` (1024×1024 transparent badge). `apps/mobile/app.json` uses the coral fallback
`#FF5A43` for the adaptive icon, and the `expo-splash-screen` plugin uses `./assets/splash-icon.png`
(width 200, white background), so prebuild generates the new badge splash instead of the old Expo
placeholder. The Play listing icon draft is `store-assets/play/icon-512x512.png`
(512×512, 32-bit RGBA with alpha, sRGB, under 1024 KB, full square with no baked corners or
shadow); approved by the client on 26 December 2026. Other drafts in `store-assets/play/`:
`feature-graphic-1024x500.png`, `phone-welcome.png` and `phone-signin.png`. The two phone
screenshots are final captures from the Android debug build on a local Android 16 emulator
(`matrimony_api36`), 1080×1920 (9:16) with no transparency: the welcome screen and the sign-in
screen. They replace the earlier web-build drafts. `phone-signin.png` was taken again after the app
was fixed to set dark status bar icons on light screens (`AppShell`), so the clock and system icons
are visible on the white sign-in screen; the welcome screen keeps light icons on its coral hero.

Checked on a local Android 16 emulator (`matrimony_api36`) with a debug build: the launcher showed
the circular coral-to-berry adaptive icon with the white NM monogram, first start showed the white
splash with the centered coral NM badge, and the app then reached the welcome screen. This check
used a debug build, not a release build.

## Content rating questionnaire — expected answers

- User-generated content, sharing of personal information, and a way to report/block: **yes**
- Digital purchases: **yes** for a `RAZORPAY` build (contact unlocks and the setup fee); **no** for `NONE` or `PLAY`, which cannot complete a purchase
- Violence, sexual content, profanity, drugs, gambling, simulated gambling: **no**
- Shares the user's current location: **no**
- Allows users to interact or exchange contact details: **yes** in a `RAZORPAY` build, after a paid unlock; **no** in `NONE` or `PLAY`, where no contact is disclosed

## Before the review

The reviewer needs a path through three gates the app enforces: the one-time code, identity
verification, and the setup fee. The review path is built: an allowlisted number signs in with a
configured code, and its first sign-in grants identity verification and the setup fee
(`docs/ops/review-account.md`). The two Render settings wait on a deploy, and the App access text
is in `docs/client/play-review-notes.md`.

The payment rule follows the build, not the app. A `RAZORPAY` build sells digital
access through Razorpay, which is acceptable for internal and closed testing but
fails Play's payments policy in production. A `PLAY` build does not sell until its
purchase tokens can be verified server-side. A `NONE` build takes no money and is
policy-clean, but then no member and no reviewer can reveal a contact, so its
listing must not be the one above. That choice is A1 in
`docs/client/launch-checklist-2026-11-30.md`; what each build can actually do is
in `docs/ops/billing-provider.md`.
