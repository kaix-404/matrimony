# Networth Matrimony - Project Status Report

**Report Date:** December 28, 2026 | **Branch:** main (b653f47) | **Repository:** `D:\matrimony`

## Executive Summary

The platform is feature-complete end to end, and the client's first feedback round is delivered. Phases 0-8 deliver the backend: authentication (with OTP delivery over MSG91), profile and discovery, payments and unlocks (including the section-15 pre-expiry reminder), trust and safety (including the report moderation queue), identity verification, notifications (with push delivery over Firebase), and the admin API with RBAC, audit logging, enrichment tooling, TOTP MFA, the section-30 moderation queue, and the Next.js admin dashboard. Phase 9 delivers the React Native member app: session persistence, OTP sign-in and registration in the client's stated order, discovery with temporary filters and sort, member previews and Razorpay checkout, the account setup fee, profile and photo management, biodata import, visibility preferences, notifications, unlocks, the feature-flagged For You feed, and a settings screen limited to the actions the client asked for. The client's own datapoint lists now drive every picker in the profile and in partner preferences, the admin console can maintain those lists without a release, and an email address can be added or moved once the client supplies the MSG91 email credentials. All gates are green with 1632 automated tests passing.

## Key Metrics

| Metric                | Value                                                |
| --------------------- | ---------------------------------------------------- |
| Automated Tests       | 1632 (1113 API + 136 Admin + 299 Shared + 84 Mobile) |
| Test Suites           | 113 (66 API + 16 Admin + 16 Shared + 15 Mobile)      |
| Admin Permission Keys | 27                                                   |
| Current Commit        | b653f47                                              |
| Status                | All Gates Green                                      |

## Implementation Status by Phase

| Phase | Module                | Status   | Key Deliverables                                                                                                      |
| ----- | --------------------- | -------- | --------------------------------------------------------------------------------------------------------------------- |
| 0     | Foundations           | Complete | Schema, config, health, security, monorepo                                                                            |
| 1     | Identity & Auth       | Complete | OTP, JWT, rotating sessions, 30-day persistence, lockout                                                              |
| 2     | Profile & Master Data | Complete | CRUD, photos, master lists, admin-maintained lists                                                                    |
| 3     | Discovery             | Complete | Two-way visibility, filters, pagination                                                                               |
| 4     | Payments & Unlocks    | Complete | Razorpay, webhooks, idempotency, expiry                                                                               |
| 5     | Trust & Safety        | Complete | Blocking, reporting, account deletion with retention-then-anonymise, report moderation queue                          |
| 6     | KYC/Verification      | Complete | Contracts, service, controller, module                                                                                |
| 7     | Notifications         | Complete | Shared contracts, API module, list endpoint, unlock pre-expiry reminder, Firebase push delivery                       |
| 8     | Admin API             | Complete | RBAC, audit, MFA, enrichment, moderation queue, Next.js dashboard, master-list console                                |
| 9     | Mobile App            | Complete | Expo SDK 57 app: auth, discovery, checkout, setup fee, profile, partner preferences, settings, notifications, For You |

## Recent Accomplishments

### Client Feedback Round

- **Sign-in persistence.** A member stays signed in for 30 days: the refresh token carries the long lifetime, the access token is refreshed transparently on the first 401, and `expo-secure-store` keeps the pair across restarts, so the app opens on the signed-in screen instead of the login screen.
- **Registration in the client's order.** Mobile plus OTP, then the net-worth band, then profile setup, then review, then identity verification, then the one-time setup fee. The API enforces the same sequence through `UserStatus`, so a client cannot skip a step by calling the endpoints out of order.
- **Settings, and only what was asked for.** Partner preferences, discovery and visibility filters, blocked members, data export/deletion requests, change mobile number, identity verification, delete account, pricing and help. Pause/resume lives on the profile screen as the visibility toggle, which is the same control the API exposes.
- **Partner preferences from the client's lists.** Religion, sub-caste, education and profession are picked from the client's datapoint lists rather than typed. Sub-castes are offered only for the religion the member prefers (a Hindu and a Muslim sub-caste list share not a single value), and changing the religion clears a sub-caste that no longer applies. Education and profession preferences reference the same list ids a profile uses, so "Manager" under two industries stays two distinct choices.

### Email Address Change (MSG91 Email)

- Settings now has "Add or change email", and the address is verified by a code sent to it: the address is not stored until the code is typed back, so a typo cannot silently put account mail somewhere unreachable.
- The code is bound to the exact mailbox it was issued for, so a code obtained for one address cannot be spent moving the account to another. It carries its own OTP purpose, so a mailbox code is never redeemable as a sign-in or as a mobile-number change.
- No sessions are revoked. Email is not a login identity here, and losing a mailbox must not sign a member out of the app they are already using.
- Delivery goes through MSG91's email API behind an `EmailGateway` seam, mirroring SMS: configured in production, or answered with a coded 503 (`EMAIL_UNAVAILABLE`); locally an unconfigured gateway echoes a development code. Both `EMAIL_TEMPLATE_ID` and `EMAIL_PROVIDER_API_KEY` are set on production (readiness reports `email` and `emailTemplate` up, checked 17 December 2026); `EMAIL_FROM_ADDRESS` defaults to the sender on the verified domain, `noreply@networthmatrimony.com`. Without the key the endpoint still fails closed rather than claiming a send, and what remains is a real delivery test to prove MSG91 accepts the template.

### Master List Console (Admin)

- The lists members pick from were read-only outside the seed, so a missing option needed a code change and a release. The console now lists every value, including retired ones, and can add, rename and retire them (`/master-lists`, `GET /admin/master-lists`, `POST /admin/master-lists/:key/values`, `POST /admin/master-lists/values/:id`).
- Nothing is deleted. Profiles reference these rows by id and sub-castes by text, so retiring removes a value from the pickers while keeping it on every profile that already chose it; renaming is how a spelling is corrected, and it reaches every profile at once.
- Structure is read from the data: a list that has sections requires one, a flat list refuses one, and a sub-caste can only be filed under a religion that already exists — a new section there would offer a religion nobody can select. A section typed with different capitalisation is matched to the existing one.
- Every change is audited with the value before and after; two new permissions (`master_data:read`, `master_data:write`) keep viewing separate from changing.

### System Status Page (Admin)

- "Is email working?" and "is For You live?" were code questions: the answers lived in environment variables nobody could read, and the first symptom was a 503 on a member's screen. The console now has a read-only page showing each integration as configured or awaiting credentials, with what that means for a member, plus every feature flag's value.
- The data comes from `GET /admin/system/health`, a `system:read` mirror of the public readiness route. The public route stays public because the deploy check and the smoke test poll it without a session; the mirror is what makes the page's permission the API's decision rather than a hidden link.
- `system:read` is a Super Admin grant: naming every missing credential describes the deployment's infrastructure, which is not the same job as day-to-day moderation.
- Payments is two rows, not one: `payments` (the Razorpay key pair, without which checkout cannot start) and `paymentWebhooks` (the webhook secret, without which a charge can succeed and never be confirmed). Collapsing them into one "payments on/off" would report the worst deployment as healthy — money taken, nothing granted.
- Object storage is deliberately not a row: its four settings are required by the API's environment schema, so an instance that boots at all has them, and a permanently green line would prove nothing.
- Nothing on the page can change anything. A provider is switched on by a deployment, and a console button that flipped one would be a way to change production with no record of who did it.

### Client Datapoints, End to End

- All six lists the client supplied are seeded and live: religion 13, mother tongue 64, education 95 in 17 sections, occupation 140 in 24 sections, sub-caste 835 across the religion blocks plus a shared "Other Sub Cast" section, and states 36.
- A parity test reads `docs/Data Points list/` directly and compares it with the seeded arrays — every value, the section it belongs to, and the religion block each sub-caste came from — so a dropped or misfiled line fails the build instead of quietly shrinking a picker. It caught one: "Designer" is listed by the client under both Engineering and Media & Entertainment, and the transcription had collapsed it into one.
- Community is wired but empty because the client has not sent a community list; the profile picker stays hidden while the list has no values rather than opening a sheet whose only row is "Not set".

### Partner Preference Fixes

- The preference read and write paths selected `country`/`state`/`city` instead of `preferredCountry`/`preferredState`/`preferredCity`. Every preference GET/PUT and every discovery search failed with a 500 for signed-in members. The selects are now typed against Prisma's own field list, with a guard test so a renamed column cannot silently return to that state.
- Education and profession preferences were added as list references (`education_id` / `profession_id`) with their own migration, pickers in a dedicated "Education and career" section, and discovery predicates that filter on them.

### Biodata Import (Member App + API)

- A member can upload a biodata (a typed/exported PDF or a plain text file) and have the recognised fields proposed for the profile form, instead of retyping every detail
- Extraction is a deterministic text parser (no OCR/LLM provider is configured) and runs server-side, so the client ships no parser; `packages/shared/src/biodata-parse.ts` is pure and unit-tested, and `apps/api/src/profile/pdf-text.ts` extracts PDF text on `node:zlib` alone (no new API dependency)
- Same three-step upload shape as photos: the API mints a presigned PUT, the client sends the bytes straight to storage, then posts the object key to `POST /profile/biodata/parse`
- The API reads the document itself and accepts only a key under the caller's own `biodata/` prefix, so it cannot be pointed at another profile's upload or an arbitrary URL; the response is a proposal, never a save
- Education, profession and community are matched against the master lists for a value id; an unmatched one is reported as still needed rather than offered as fillable text
- The member app shows each extracted value with its confidence for review and confirm, the user unticks what is wrong, and the save goes through the ordinary PATCH with the same validators

### Phase 9 - Member App (Expo + React Native)

- `apps/mobile` (`@matrimony/mobile`): Expo SDK 57.0.34, React Native 0.86.3, React 19.2.3, Expo Router 57, strict TypeScript, consuming `@matrimony/shared` contracts; typed API client validates every request body and response with Zod. SDK 57 carries React 19.2.3, the same version the admin dashboard pins, so the Metro resolver that existed only to keep one copy of React in the bundle is gone. It targets Android 16 (API 36), the level Google Play requires of new apps since 31 August 2026, and compiles against build-tools 36.0.0 and NDK 27.1.12297006; the CI workflow installs those in place of the SDK 52-era platform 35, build-tools 35.0.1 and NDK 26. Regression testing on physical devices (Razorpay checkout, push delivery, secure-store restore, Android edge-to-edge) is still outstanding
- Auth and onboarding: phone OTP request/verify, registration, rotating access/refresh tokens in `expo-secure-store` with transparent refresh on 401, `useRequireAuth` gate, and profile creation with completeness prompts
- Discovery: cursor-paginated infinite feed of locked cards, temporary filters (age, height, city, state, education, profession, verified photos) and sort applied per request, plus a filter/sort bottom sheet; the API now parses nested filter query objects
- Member previews and payments: locked/unlocked/expired states, Razorpay checkout in a WebView with the order `key_id`, status polling against `GET /payments/:id`, and unlock expiry shown in the matches tab
- Account setup fee: verified accounts move to `AWAITING_SETUP_FEE`; the home feed gates until payment, with a dedicated screen showing the Rs 15.00 + 18% GST = Rs 17.70 breakdown and a one-time order
- Profile: own profile with completeness, field editing from the client's datapoints, direct-to-storage photo upload with primary/delete management, biodata import, and a visibility toggle
- Settings: partner preferences, discovery/visibility filters, blocks, data requests, change mobile number, verification, delete account, pricing and help
- Notifications: in-app list with unread badges and push registration through `expo-notifications` -> `POST /devices`; dead tokens are pruned server-side
- For You: curated interest picker, recommendation cards ranked by shared-interest overlap with the common tags shown, a fifth tab, and a graceful "coming soon" state while `FEATURE_AI_RECOMMENDATIONS` is off
- Test suite: Jest via the `jest-expo` preset runs the member app's logic (feed view model, interest helpers) and joins the root `npm run verify` gate; CI also bundles the app (`expo export --platform web`) so a broken route or import fails before a device build

### Unlock Pre-Expiry Reminder (Section 15 / C3)

- `UNLOCK_EXPIRY_REMINDER_HOURS` was configured but unused; a sweep now records one notification per unlock about two hours before it expires
- `ContactUnlock.reminderSentAt` marks a reminder sent and the claim is a conditional update, so a restart, redeploy or second instance cannot notify a buyer twice
- `UnlockExpiryReminder` follows the existing sweeper/`ClockDriftGuard` timer shape (5-minute interval, `unref`, boot sweep, failures logged not thrown)
- Channel is `PUSH`; the row also remains in the in-app list, which is not filtered by channel

### Push Delivery over Firebase (Section 42, resolves GAP-12's push half)

- `PushGateway` seam bound to `FcmPushGateway` in `PushModule`: FCM HTTP v1 with a service-account assertion (RS256 JWT exchanged for a cached OAuth2 token) on `node:crypto` - no legacy server key, no `firebase-admin`; fails closed when unconfigured
- `DeviceToken` model + `DevicePlatform` enum; `NotificationStatus` gains `SENDING` for the in-flight claim; migration `20261014140000_device_tokens_push`
- `POST/GET /devices` and `DELETE /devices/:token` under `JwtAuthGuard`; registration upserts on the token and reassigns its owner, and the token is never echoed back
- `PushDispatchService` claims a row `PENDING` -> `SENDING` with a conditional update (at-least-once, never twice-per-worker), requeues a stale `SENDING` row, prunes a token FCM reports `UNREGISTERED`, and marks `SENT`/`FAILED`; `PushDispatchSweeper` runs on a 60-second timer
- A `PUSH` row for a member with no device stays `PENDING` and is delivered once one is registered

### SMS OTP Delivery (MSG91, resolves GAP-12)

- `SmsGateway` seam (abstract class) with a `Msg91SmsGateway` on MSG91's Flow API, bound like the payment gateway so tests substitute it without the network; a small `SmsModule` keeps the module graph acyclic
- `AuthController.requestOtp` sends the code via MSG91 in production and fails closed (401) when MSG91 is unconfigured; outside production it still echoes `dev_code` so the flow stays testable without a provider account
- Flow API rather than MSG91's SendOTP API, because the platform owns OTP state (hashed, attempt-counted, expired, consumed at later steps); the code travels as a template variable and MSG91 only delivers it
- New config `SMS_TEMPLATE_ID` / `SMS_OTP_TEMPLATE_VAR` / `SMS_COUNTRY_CODE`; 9 gateway tests

### Admin MFA (TOTP)

- Hand-rolled RFC 6238 TOTP and AES-256-GCM secret-at-rest encryption, no new dependency
- Opt-in self-service enrollment; the secret is persisted only after a matching code
- Login for an MFA-enabled admin returns a signed challenge; only the verify endpoint issues a session
- Wrong codes share the password lockout counter; disable requires a current code; audited admin:manage reset for lost devices

### Account Retention Purge (Section 21)

- `deleteAccount` set `purgeAfter` but nothing read it; a new `AccountRetentionSweeper` now anonymises an account once its retention window closes
- `AccountDeletionService.purgeDue` overwrites the mobile with a per-account tombstone (`purged:<id>`, so the real number can register again), clears email, blanks the profile's PII and demographics, and deletes photos and interests
- Payment and ContactUnlock records are kept, because section 21 retains the accounting for a person who is erased; the `User`/`Profile` rows survive anonymised, so their foreign keys stay intact
- Idempotent by construction: the query matches only `isAnonymised: false` rows past `purgeAfter`, so a re-run or a second instance is a no-op

### Report Moderation Queue (Section 30)

- GET /admin/reports (status filter + cursor pages), GET /admin/reports/:id, POST /admin/reports/:id/review, all behind report:review
- Resolution is terminal and pairs action with status; notes required to action
- SUSPEND suspends the reported account as its only side effect, guarded against reviving a DELETED account
- Every review writes a report:review audit row

### AI Recommendations (Backend + For You tab)

- Curated interest tags with GET/PUT /profile/interests
- Feature-flagged For You feed (GET /recommendations) ranked by shared-interest overlap
- Reuses the existing discovery eligibility and two-way acceptance scope
- The member app exposes it as a fifth tab with an interest picker and a flag-off state

### Admin Dashboard (Next.js)

- `apps/admin` (`@matrimony/admin`): Next.js 16 App Router + React 19, talking only to the admin API
- Backend-for-frontend auth: the token pair lives only in httpOnly cookies; an edge proxy guards every route and refreshes the access token before it expires
- Password-then-TOTP login; session route handlers re-validate every API response with the shared Zod contracts
- Pages: overview, moderation queue (status filter + detail review form), profile review, photo review, identity checks, data requests, member list and detail, pricing, master lists, administrators/roles, and a read-only system status page (behind `system:read`) reporting each integration as configured or awaiting credentials
- Build pinned to webpack (the Next 16 Turbopack default panics writing this app's route chunks on Windows)

## Quality Assurance

- Tests: 1632 passed (1113 API + 136 Admin + 299 Shared + 84 Mobile)
- Typecheck: PASS (workspaces + tools, including the seed and the mobile app)
- Lint: PASS
- Build: PASS (shared + API + admin)
- Parity: the seeded master lists are compared line by line with the client's own files on every test run
- Full verification: PASS

## Next Steps

- **Community values from the client.** The list is wired end to end but has no values because no community list was supplied; once they send one it can be entered in the console without a release.
- **State spellings.** `Orissa`, `Pondicherry` and `Delhi / NCR` are exactly as the client's file spells them. If they want Odisha/Puducherry, the console can rename them (profiles follow the row) once they confirm.
- Device-level QA of the Expo app (dev build); the store identifiers are already set (`com.networth.matrimony` on both platforms)
- Live provider checks: a real Razorpay payment and webhook, a real FCM push, and a real MSG91 SMS/email round trip. SMS is fully configured — key, sender, template and the DLT entity and template ids — and a real MSG91 SMS reached the handset on 30 December 2026 with the code in place, so the delivery test is done; those two DLT settings are recorded rather than read, so the delivered SMS is what proves the registration. Razorpay's key pair and webhook secret are both present — readiness reports `payments` and `paymentWebhooks` configured on the live instance — so payments are blocked only on an end-to-end test with a real card and a real webhook delivery, not on a credential. Email is now configured — readiness reports `email` and `emailTemplate` up — so what remains is a real delivery test, not a credential; `EMAIL_FROM_ADDRESS` already defaults to `noreply@networthmatrimony.com` on the verified domain
- Flip `FEATURE_AI_RECOMMENDATIONS` on after a gradual rollout decision. It is declared `false` in `render.yaml`, so For You is off in production and the endpoint answers `{ enabled: false }` rather than erroring; a rollout is that value set to a percentage (for example `"10"`) plus a redeploy, which is why it lives in the blueprint instead of in a dashboard-only setting.
- Client clarifications all closed: GAP-2 (net-worth boundaries) resolved, GAP-11 privacy wording accepted (R2 best-effort APAC), GAP-12 email via MSG91
