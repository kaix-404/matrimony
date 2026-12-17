# Networth Matrimony - Store Submission Requirements

**Prepared:** November 13, 2026 | **Applies to:** `apps/mobile` (Expo / React Native) | **Stores:** Google Play, Apple App Store

## Verdict

Neither store can accept the app today, but Play is no longer blocked on the code: the SDK level, the signed AAB and the reviewer path are built, and the checkout provider is a build setting (`BILLING_PROVIDER`) rather than a reason the API cannot ship. What remains on the Play side is reviewer configuration, an instance that does not sleep, and the commercial decision about which build is submitted and what it may sell. Apple is unchanged: there is still no iOS build pipeline, and its payment rule is stricter than Google's.

| Store           | Can submit today | Hard blockers                                                                                      |
| --------------- | ---------------- | -------------------------------------------------------------------------------------------------- |
| Google Play     | No               | Reviewer settings, an awake backend, and the payments decision for the build submitted             |
| Apple App Store | No               | In-App Purchase, reviewer access not yet exercised on iOS, no iOS build pipeline, no iPad decision |

The platform requirements below were checked on 13 November 2026 and change on Google's and Apple's schedule, not ours. Re-check them before submitting.

## Common Requirements

### The SDK upgrade is done; device testing is what remains

The app moved from **Expo SDK 52 / React Native 0.76.9** to **Expo SDK 57.0.34 / React Native 0.86.3**, which targets **Android 16 (API level 36)** — the level Google Play has required of new apps and updates since 31 August 2026 — where SDK 52 targeted API 34 and would have been refused outright. The CI workflow now installs platform 36, build-tools 36.0.0 and NDK 27.1.12297006, the toolchain React Native 0.86.3 compiles against, in place of the SDK 52-era platform 35, build-tools 35.0.1 and NDK 26. On iOS the same upgrade brings current privacy-manifest support and a maintained Expo module set. What it leaves is regression testing on physical devices, not the upgrade itself.

### Selling access inside the app is the second problem

The setup fee and the contact unlock are digital entitlements rather than physical goods, so both stores require their own billing: Google offers Play Billing, Apple requires In-App Purchase and forbids steering a user to an external payment page. That rule decides what a shipping build may sell, not whether one can be built. `BILLING_PROVIDER` selects the checkout provider, so the API deploys as Razorpay (`RAZORPAY`, today's behaviour), as a build that sells nothing (`NONE`, a free directory), or as Play Billing (`PLAY`, which buys through Google's own sheet and verifies the purchase server-side). A `RAZORPAY` build is fine for internal and closed testing and fails the production policy; a `NONE` build is policy-clean but nobody can reveal a contact; `PLAY` has both halves and still needs its products to exist in Play Console before anyone can buy. The decision is still commercial — it fixes the listing and the roadmap — but it no longer decides whether we can produce a build (see `docs/ops/billing-provider.md`).

### Reviewers must be able to use the app

Every screen sits behind three gates: an SMS one-time code, identity verification, and the setup fee. A reviewer has no Indian number to receive the code, and even with one could not pass verification or payment to reach discovery, previews, unlocks or the profile. Both stores reject apps they cannot get into, and Apple asks for a demo account explicitly. A review path is therefore a feature, and it is built: an allowlisted number signs in with a configured code, and its first sign-in grants identity verification and the setup fee. What is left is configuration — `REVIEW_ACCOUNT_MOBILES` and `REVIEW_ACCOUNT_CODE` on the API, then `npm run review:readiness` before submitting (`docs/ops/review-account.md`) — and the fact that the contact unlock is still a real payment in a `RAZORPAY` build and impossible in a `NONE` one.

### The backend must be awake and complete

The API runs on Render's free tier and sleeps when idle, so a reviewer's first request can take 30 to 60 seconds and look like a hung app. The community list is empty, so one profile picker is hidden rather than complete. Email is now configured: readiness reports `email` and `emailTemplate` up (checked 17 December 2026), so adding or changing an email address works once one real email delivery is confirmed (A3 in `docs/client/launch-checklist-2026-11-30.md`).

### Data protection disclosures

Both stores require a privacy policy URL, and both require disclosures that match what the app actually collects: mobile number, email, date of birth, photographs, partner preferences, address at state, district and city level as typed by the member (the app collects no device location), Aadhaar-derived verification state, and — only in a build that sells — the payment history Razorpay holds. Aadhaar handling is consent-based and mediated by DigiLocker through Cashfree, which is the right answer to a reviewer's question, and it is written down in the drafts.

The legal pages are drafted and routed on the website: `landing/privacy.html` at https://networthmatrimony.com/privacy and `landing/terms.html` at https://networthmatrimony.com/terms, served by `landing/server.js`. Both are drafts until the yellow placeholders are filled and a lawyer reviews them (`docs/client/legal-review-brief.md`; item A8 in `docs/client/launch-checklist-2026-11-30.md`). Account deletion already exists in the app, which satisfies both stores' in-app requirement, and the web deletion page is at https://networthmatrimony.com/delete-account.

## Google Play

### Technical requirements

| Requirement        | Current state                                                                                                                                                                           | What is needed                                                                                                                                                                                                                                                          |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Artifact format    | CI runs `bundleRelease` and publishes `app-release.aab`, signed with the Play upload key                                                                                                | Nothing for the format; APKs have not been accepted for new apps since August 2021                                                                                                                                                                                      |
| Target API level   | SDK 57 targets API 36                                                                                                                                                                   | Nothing for the level itself; regression-test on devices                                                                                                                                                                                                                |
| Signing            | Upload key held outside the repository; CI signs with it from four `ANDROID_UPLOAD_*` secrets and asserts the bundle's certificate                                                      | Enrol Play App Signing on the first upload, confirm the upload certificate in Play Console, back up the keystore and its passwords                                                                                                                                      |
| Version code       | CI sets `1000 + GITHUB_RUN_NUMBER` through `apps/mobile/app.config.js` and asserts it from the built AAB; EAS production builds use `autoIncrement` with `cli.appVersionSource: remote` | Nothing per upload; raise `VERSION_CODE_BASE` only if the run counter is reset                                                                                                                                                                                          |
| Package name       | `com.networth.matrimony`                                                                                                                                                                | Nothing; already correct                                                                                                                                                                                                                                                |
| Permissions        | None beyond the SDK defaults                                                                                                                                                            | Nothing; the unused `RECORD_AUDIO` declaration is removed                                                                                                                                                                                                               |
| Reproducible build | Backup rules and release signing both written during `prebuild`, by `plugins/with-secure-store-backup-rules` and `plugins/with-release-signing`                                         | Backup rules: nothing. Signing: a cloud EAS build would need the same four `MATRIMONY_*` variables in its build profile, because the key is not in the repository. Version code: EAS keeps the counter on its own servers, so the app-config value does not apply there |

### Release signing

The upload key is an RSA 2048-bit key in a PKCS#12 keystore with a 10,000-day validity, alias `upload`. It is generated and kept **outside the repository** — `apps/mobile/.gitignore` also excludes `*.jks`, but the file is never meant to be in the checkout at all — and gradle never sees it on disk in CI, only decoded into `$RUNNER_TEMP` for the length of the job.

`plugins/with-release-signing.js` is what makes `prebuild` sign correctly: Expo's template signs the release build type with the debug keystore, so the plugin adds a `release` signing config (PKCS#12 stated explicitly, not inferred from the file name) that reads four values from the environment (or from gradle properties of the same names) and makes gradle **refuse to package a release bundle** when any of them is missing. A debug build, an IDE sync or a configuration-only run is unaffected.

| Variable                             | Repository secret                  | Value                                           |
| ------------------------------------ | ---------------------------------- | ----------------------------------------------- |
| `MATRIMONY_UPLOAD_KEYSTORE_PATH`     | `ANDROID_UPLOAD_KEYSTORE_BASE64`   | CI writes the decoded keystore here             |
| `MATRIMONY_UPLOAD_KEYSTORE_PASSWORD` | `ANDROID_UPLOAD_KEYSTORE_PASSWORD` | Keystore password                               |
| `MATRIMONY_UPLOAD_KEY_ALIAS`         | `ANDROID_UPLOAD_KEY_ALIAS`         | `upload`                                        |
| `MATRIMONY_UPLOAD_KEY_PASSWORD`      | `ANDROID_UPLOAD_KEY_PASSWORD`      | Key password (same as the keystore for PKCS#12) |

The generated keystore, its passwords and the base64 form of the keystore are all in one directory on the operator's machine, next to a `credentials.txt` that holds the passwords. That directory is the backup: losing it before Play App Signing is enrolled means a new upload key, a key-reset request, and no way to update the app in the meantime.

To create the two secret values from an existing keystore:

```bash
base64 -w0 upload-keystore.p12                 # ANDROID_UPLOAD_KEYSTORE_BASE64
keytool -list -v -keystore upload-keystore.p12 -alias upload   # shows the SHA-256 to check against Play
```

After the build, CI reads the certificate back out of the AAB itself (`keytool -printcert -jarfile`, the only tool that reads a bundle's JAR signature) and fails unless its SHA-256 equals the upload key's and the owner is not `CN=Android Debug`. Both values are printed to the run summary, so a wrong key is visible without the job log.

The workflow now produces that bundle. Run 220 (commit `62fad01`) completed green with versionCode 1220 and `targetSdkVersion` 36, and the AAB's certificate matched the upload key's `7D:D3:…:B7:8C`, owner `CN=Networth Matrimony, OU=Mobile, O=Networth Matrimony, C=IN`. There is deliberately no debug-signed fallback: if the four secrets are removed or a password is rotated wrongly, the job fails at the decode step instead of publishing a bundle Play would reject.

### Policy requirements

- **Payments.** Digital content must use Google Play Billing. A `RAZORPAY` build sells through Razorpay, which is acceptable on a closed track and not in production; `NONE` and `PLAY` builds sell nothing and are not affected. Which one is submitted is A1 in the client checklist.
- **Data safety form.** Mandatory for every app and must match the app's real collection, including Aadhaar-derived data and photographs. An inaccurate declaration is itself a policy violation.
- **Account deletion.** The app has an in-app deletion path, which is required. Play also expects a web-accessible way to request deletion.
- **User-generated content.** Profile text and photographs make this a UGC app: reporting, blocking, moderation and a published contact route are all required. All four exist.
- **Ads.** The app serves no ads, which must be declared in the listing.

### Store listing assets

- App icon at 512 by 512 PNG, plus the adaptive icon already in the project.
- Feature graphic at 1024 by 500, no transparency.
- At least two phone screenshots, 320 to 3840 pixels per side.
- Short description, full description, category, contact email and the privacy policy URL: https://networthmatrimony.com/privacy (draft until the placeholders are filled and reviewed).

### Testing before production

A new personal developer account must run a closed test with at least twelve testers who stay opted in for fourteen consecutive days before production access is granted. An organisation account is not subject to that gate. Either way, a closed track is where the review account, the fee waiver and the sleeping backend should be proven before a public release.

## Apple App Store

### Technical requirements

| Requirement       | Current state                                 | What is needed                                                     |
| ----------------- | --------------------------------------------- | ------------------------------------------------------------------ |
| Build pipeline    | No iOS workflow; Android only                 | EAS cloud build, or a macOS machine with Xcode                     |
| Apple account     | None in the repository                        | Apple Developer Program membership and an App Store Connect record |
| Bundle identifier | `com.networth.matrimony`                      | Nothing; already correct                                           |
| Build number      | Not set                                       | `ios.buildNumber`, incremented per upload                          |
| Push              | Client registers `IOS`; API sends through FCM | An APNs key uploaded to Firebase, or iOS push silently fails       |
| Privacy manifest  | Not verified                                  | `PrivacyInfo.xcprivacy` present and complete at build time         |
| iPad              | `supportsTablet` is true                      | Either test on iPad and supply iPad screenshots, or set it false   |

### Policy requirements

- **In-App Purchase (Guideline 3.1.1).** Digital features must be sold through StoreKit, with no link or button that steers a user to an external payment page. This is stricter than Google's rule and there is no exception that fits a contact unlock.
- **Reviewer access (Guideline 2.1).** A working demo account is required, and the account must reach the app's substantive screens.
- **User-generated content (Guideline 1.2).** Reporting, blocking, moderation, a filter for objectionable material, and published terms with a contact route. Reporting, blocking and moderation are built; the terms are drafted at https://networthmatrimony.com/terms and publish after the placeholders are filled and reviewed.
- **Privacy and data (Guideline 5.1.1).** Purpose strings for every permission, a privacy policy, accurate App Privacy answers, and in-app account deletion. The last is already implemented.
- **Sign in with Apple (Guideline 4.8).** Not triggered: the app offers no third-party or social login, only mobile plus one-time code.
- **Age rating.** A matrimony app with user-generated content and contact exchange will land in the highest age bracket the store offers.

### Store listing assets

- App icon at 1024 by 1024.
- Screenshots for the current required device sizes, plus iPad screenshots while `supportsTablet` is true.
- Description, keywords, support URL, marketing URL and the privacy policy URL: https://networthmatrimony.com/privacy (draft until the placeholders are filled and reviewed).
- App Privacy answers covering every data type collected.

### Testing before release

TestFlight is the equivalent of Play's closed track. Internal testers need no review; external testers do, so the review account should be exercised internally first. App Review typically answers within a day or two, but a rejection returns a written reason and costs another cycle.

## Implementation Status

| Area                | Requirement                                                        | Status  | Owner  |
| ------------------- | ------------------------------------------------------------------ | ------- | ------ |
| Framework           | Expo SDK 57 / RN 0.86.3                                            | Done    | Us     |
| Android artifact    | AAB instead of APK                                                 | Done    | Us     |
| Android target API  | API 36                                                             | Done    | Us     |
| Android build       | Config plugin for secure-store resources                           | Done    | Us     |
| Android signing     | Upload key from repository secrets, certificate asserted           | Done    | Us     |
| Android             | Version code derived per run and asserted from the AAB             | Done    | Us     |
| iOS                 | Build number auto-increment configured, no iOS build yet           | Work    | Us     |
| Android permissions | Remove unused `RECORD_AUDIO`                                       | Done    | Us     |
| iOS build           | EAS iOS build and Apple account                                    | Blocker | Client |
| iOS push            | APNs key in Firebase                                               | Blocker | Client |
| Payments            | Choose what the build sells; Play Billing verification if it sells | Open    | Client |
| Review access       | Number and code set on the API, readiness run before submitting    | Config  | Client |
| Backend             | Paid instance or keep-alive during review                          | Work    | Client |
| Backend             | Email credentials                                                  | Work    | Client |
| Backend             | Community list values                                              | Work    | Client |
| Listing             | Privacy policy and terms drafts at `/privacy` and `/terms`         | Draft   | Both   |
| Listing             | Screenshots and feature graphic                                    | Work    | Client |
| Play testing        | Closed test, 12 testers over 14 days                               | Gate    | Client |
| Apple testing       | TestFlight build and external review                               | Gate    | Client |
| Documentation       | Status report and this document state SDK 57 / RN 0.86.3           | Done    | Us     |

## Suggested Sequence

1. Decide the payments model. The listing copy, the content-rating answer and the store's payment rule all follow from it, so they cannot be finalised first — but the build no longer waits on it.
2. Test the SDK 57 upgrade on a physical Android device and an iPhone: checkout, push, secure-store restore and edge-to-edge are all behaviour a typecheck cannot see.
3. Switch on and prove the review path: the number and code set on the API, four bands with a current price and an approved profile, and the reviewer's walk through sign-in, verification and the fee waiver rehearsed on the build that will be submitted.
4. Produce the AAB for Play and the iOS build for TestFlight; set up signing, Play App Signing and the APNs key.
5. Prepare the listing and privacy material for both stores, then run the closed test and TestFlight before requesting production review.

## Decisions Needed

- Which billing route the product takes: Google Play Billing and Apple IAP, or selling access outside the stores and shipping the app as a free directory. `BILLING_PROVIDER` can build either today; this decision says which is submitted and what the listing sells.
- Whether a review account is acceptable in production, and if so what it may see.
- Who owns the Google Play Console and Apple Developer accounts, and who holds the recovery credentials.
- Who approves the legal drafts after the placeholders are filled, and when they can be published. We wrote the drafts and host them on the website at `/privacy` and `/terms`; the client fills the entity details and a lawyer reviews them.

## Sources

- Google Play target API level requirement: https://developer.android.com/google/play/requirements/target-sdk
- Google Play target API levels, Play Console Help: https://support.google.com/googleplay/android-developer/answer/11926878
- Google Play Billing: https://developer.android.com/google/play/billing
- Play App Signing and upload keys: https://support.google.com/googleplay/android-developer/answer/9842756
- Sign your app (upload key, Play App Signing): https://developer.android.com/studio/publish/app-signing
- Reading a signing certificate with keytool: https://developers.google.com/android/guides/client-auth
- App Store Review Guidelines: https://developer.apple.com/app-store/review/guidelines/
- Apple privacy manifests: https://developer.apple.com/documentation/bundleresources/privacy_manifest_files
