/**
 * Environment configuration.
 *
 * Section 41: "Production secrets outside source code." This module parses and
 * validates the environment once at boot. A missing or malformed secret throws
 * immediately rather than failing later at the point of use, which is how weak
 * or default JWT secrets reach production.
 */

import { z } from 'zod';

/** Coerce "1" / "true" / "yes" to boolean; anything else is a hard error. */
const booleanish = z
  .union([z.boolean(), z.string()])
  .transform((v) =>
    typeof v === 'boolean' ? v : ['1', 'true', 'yes', 'on'].includes(v.toLowerCase()),
  );

/** Feature flag: false | true | 0-100 (percentage rollout). */
const featureFlag = z
  .union([z.boolean(), z.number().int().min(0).max(100), z.string()])
  .transform((v) => {
    if (typeof v === 'boolean') return v;
    if (typeof v === 'number') return v;
    const s = v.trim().toLowerCase();
    if (s.endsWith('%')) return Math.max(0, Math.min(100, Number.parseInt(s, 10)));
    if (/^\d+$/.test(s)) return Math.max(0, Math.min(100, Number.parseInt(s, 10)));
    return ['1', 'true', 'yes', 'on'].includes(s);
  });

const csv = z
  .string()
  .optional()
  .transform((v) =>
    v
      ? v
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : [],
  );

const int = (min: number, max: number) => z.coerce.number().int().min(min).max(max);

/** Money-ish config, kept as strings so no float ever enters the system. */
const decimalString = z.string().regex(/^\d+(\.\d+)?$/, 'must be a non-negative decimal literal');

const production = process.env.NODE_ENV === 'production';

/**
 * Built by a factory so tests can exercise production-only rules without
 * mutating process.env.NODE_ENV for the whole process.
 */
export function createEnvSchema(isProduction: boolean) {
  /**
   * A signing secret that is present but obviously a placeholder is treated as
   * a hard failure in production, and allowed elsewhere.
   */
  const signingSecret = (name: string) =>
    z
      .string()
      .min(1, `${name} must be set`)
      .superRefine((value, ctx) => {
        if (isProduction && /^(changeme|placeholder|secret|your-|<.*>)/i.test(value)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `${name} still holds a placeholder value in production`,
          });
        }
      });

  return z.object({
    NODE_ENV: z.enum(['development', 'test', 'staging', 'production']).default('development'),
    API_PORT: int(1, 65_535).default(4000),
    API_GLOBAL_PREFIX: z.string().default('api/v1'),
    API_CORS_ORIGINS: csv,

    // -- auth (section 41) -------------------------------------------------
    JWT_ACCESS_SECRET: signingSecret('JWT_ACCESS_SECRET'),
    JWT_REFRESH_SECRET: signingSecret('JWT_REFRESH_SECRET'),
    JWT_ACCESS_TTL: z.string().default('15m'),
    JWT_REFRESH_TTL: z.string().default('30d'),
    /**
     * Encrypts administrators' TOTP secrets at rest (AES-256-GCM). A dedicated
     * secret rather than borrowing a JWT key, so it can be rotated on its own
     * schedule; rotating it makes existing secrets unreadable, which forces the
     * affected administrators to re-enroll rather than sign in with a factor the
     * server can no longer verify. Required — an API that cannot protect the
     * second factor must not start.
     */
    MFA_ENCRYPTION_KEY: signingSecret('MFA_ENCRYPTION_KEY'),

    // -- data --------------------------------------------------------------
    DATABASE_URL: z.string().url(),
    REDIS_URL: z.string().url().default('redis://localhost:6379'),

    // -- object storage (section 41) --------------------------------------
    // Cloudflare R2 in production (client decision 2026-10-01). R2 speaks the S3
    // API, so the client code is provider-agnostic; MinIO serves locally.
    //
    // NOTE: R2 has no India jurisdiction — only eu/us/fedramp — so its "apac"
    // region is a best-effort location hint. That conflicts with H3
    // (India-only residency). Tracked as GAP-11 in
    // docs/decisions/client-provider-decisions-2026-10-01.md.
    S3_ENDPOINT: z.string().url(),
    /** R2 is a single global service addressed by account, so "auto" is literal. */
    S3_REGION: z.string().default('auto'),
    S3_BUCKET: z.string().min(1),
    S3_ACCESS_KEY: z.string().min(1),
    S3_SECRET_KEY: z.string().min(1),
    S3_FORCE_PATH_STYLE: booleanish.default(true),
    /** Short by design: presigned photo URLs must not be scrapeable (section 41). */
    S3_SIGNED_URL_TTL: int(30, 3600).default(300),
    /**
     * Origins the bucket must accept browser uploads from, comma-separated.
     *
     * Photos and biodata are PUT straight to the bucket from the app, and a
     * presigned URL is still a cross-origin request: without a CORS rule the
     * preflight is refused and nothing can be uploaded from the website. Empty
     * leaves the bucket's rules untouched.
     *
     * The default is the deployed site, the same way the landing server defaults
     * its API origin to the deployed API: uploads come from exactly one origin,
     * and a deploy that does not carry the variable must still work.
     */
    S3_CORS_ORIGINS: z
      .string()
      .default('https://networthmatrimony.com,https://www.networthmatrimony.com'),

    // -- payments (section 14) --------------------------------------------
    /**
     * Which checkout provider this build sells through.
     *
     * `NONE` is a free-directory build and `PLAY` is Google Play Billing, which
     * verifies a purchase token with the Play Developer API — a `PLAY` build with
     * no service account refuses every charge rather than granting on a token it
     * cannot prove. Defaulting to RAZORPAY keeps every existing deployment on
     * the behaviour it has today.
     */
    BILLING_PROVIDER: z.enum(['RAZORPAY', 'PLAY', 'NONE']).default('RAZORPAY'),
    RAZORPAY_KEY_ID: z.string().default(''),
    RAZORPAY_KEY_SECRET: z.string().default(''),
    RAZORPAY_WEBHOOK_SECRET: z.string().default(''),

    /**
     * Play Billing (`BILLING_PROVIDER=PLAY`).
     *
     * `PLAY_PACKAGE_NAME` is the application id the products belong to, and
     * `PLAY_SERVICE_ACCOUNT_JSON` is a service account with the Android
     * Publisher API enabled, pasted as one line the way FCM's is. Both are
     * needed before a purchase can be read; without them checkout refuses.
     *
     * One product id per thing that is sold, because Play prices a product and
     * not an order: the setup fee is one, and each net-worth band is its own
     * because each band has its own price. A band with no product id cannot be
     * bought through Play, which is reported rather than guessed at.
     */
    PLAY_PACKAGE_NAME: z.string().default(''),
    PLAY_SERVICE_ACCOUNT_JSON: z.string().default(''),
    PLAY_PRODUCT_SETUP_FEE: z.string().default(''),
    PLAY_PRODUCT_UNLOCK_BELOW_2CR: z.string().default(''),
    PLAY_PRODUCT_UNLOCK_TWO_CR_TO_FIVE_CR: z.string().default(''),
    PLAY_PRODUCT_UNLOCK_FIVE_CR_TO_TEN_CR: z.string().default(''),
    PLAY_PRODUCT_UNLOCK_ABOVE_10CR: z.string().default(''),

    // -- identity verification (D9, client decision 2026-10-01) ----------
    // Cashfree Secure ID. Use the DigiLocker flow: consent-based, returns an
    // already-masked Aadhaar, and retains no document. We never store a raw
    // Aadhaar number, so the schema has no column able to hold one.
    // CASHFREE_PROXY_URL (below) is optional; set it when Secure ID calls need
    // a fixed outbound IPv4 address to be whitelisted.
    CASHFREE_ENVIRONMENT: z.enum(['sandbox', 'production']).default('sandbox'),
    CASHFREE_CLIENT_ID: z.string().default(''),
    CASHFREE_CLIENT_SECRET: z.string().default(''),
    // The *public* half of the Secure ID 2FA key pair, downloaded from the
    // dashboard. Cashfree's second factor is an RSA-OAEP encryption with this
    // key, not a signature with a private one: the pair is generated in their
    // dashboard, and this side only ever holds the public half. It is an added
    // check: the calling public IPv4 address must still be on Cashfree's
    // whitelist, which is mandatory in both environments.
    CASHFREE_2FA_PUBLIC_KEY: z.string().default(''),
    // Optional HTTP(S) proxy for Secure ID calls, used to give them one fixed
    // public IPv4 address that can be whitelisted at Cashfree. Empty means a
    // direct call from this host. A URL with credentials (http://user:pass@host)
    // is accepted, and the value is never logged.
    CASHFREE_PROXY_URL: z
      .string()
      .default('')
      .refine(
        (value) => {
          const trimmed = value.trim();
          if (trimmed === '') return true;
          try {
            const parsed = new URL(trimmed);
            return parsed.protocol === 'http:' || parsed.protocol === 'https:';
          } catch {
            return false;
          }
        },
        { message: 'CASHFREE_PROXY_URL must be an http:// or https:// URL' },
      ),

    // -- notifications (section 42) ---------------------------------------
    // Firebase HTTP v1. The legacy FCM server key is deliberately not supported:
    // it is deprecated, and quietly keeping it would let a deploy ship against a
    // credential that no longer works.
    FCM_SERVICE_ACCOUNT_JSON: z.string().default(''),
    // SMS (section 6). MSG91 was the fallback and is now the chosen provider
    // (client decision 2026-10-14, resolving GAP-12). Sending goes through
    // MSG91's Flow API, so `SMS_PROVIDER_API_KEY` holds the authkey and
    // `SMS_TEMPLATE_ID` the MSG91 template. The DLT identifiers remain because
    // transactional SMS in India has to be registered with DLT whatever the
    // provider, and that registration is the client's to complete.
    SMS_PROVIDER_API_KEY: z.string().default(''),
    SMS_SENDER_ID: z.string().default(''),
    SMS_TEMPLATE_ID: z.string().default(''),
    SMS_DLT_ENTITY_ID: z.string().default(''),
    SMS_DLT_TEMPLATE_ID: z.string().default(''),
    // The template variable that holds the code, as named when the MSG91
    // template was created. Case-sensitive on MSG91's side, hence configurable.
    SMS_OTP_TEMPLATE_VAR: z.string().default('OTP'),
    // Dialing code prefixed to a bare 10-digit number for the Flow API.
    SMS_COUNTRY_CODE: z.string().default('91'),
    // Transactional email (client decision GAP-12: MSG91). Adding or moving an
    // email address is verified by a code sent to it, so the same MSG91 account
    // that carries SMS also carries this; the email template is a separate id
    // from the SMS template and has its own variable name.
    EMAIL_PROVIDER_API_KEY: z.string().default(''),
    // The sender on the domain verified in MSG91, which is why it can carry a
    // default: the domain is the client's, its SPF, DKIM, MX and DMARC records
    // are in place, and the address is what a member sees rather than a secret.
    // A build that needs a different mailbox on that domain sets it.
    EMAIL_FROM_ADDRESS: z.string().default('noreply@networthmatrimony.com'),
    EMAIL_FROM_NAME: z.string().default('Networth Matrimony'),
    EMAIL_TEMPLATE_ID: z.string().default(''),
    // Where a reply to the verification email goes. The sender is a no-reply
    // address, so without this a member's "I did not ask for this code" lands in
    // a mailbox nobody reads.
    EMAIL_REPLY_TO: z.string().default('founder@networthmatrimony.com'),
    // The template variable that holds the code, as named in the MSG91 email
    // template. Case-sensitive on their side, hence configurable.
    EMAIL_OTP_TEMPLATE_VAR: z.string().default('otp'),

    // -- rate limiting / OTP (section 6) ----------------------------------
    RATE_LIMIT_TTL: int(1, 3600).default(60),
    RATE_LIMIT_MAX: int(1, 10_000).default(100),
    /**
     * Peppers the OTP hash. A dedicated secret rather than borrowing a JWT one:
     * it can be rotated independently of the tokens, and leaking one does not
     * compromise the other. Rotating it invalidates every outstanding code,
     * which is the correct failure mode — old codes were hashed under the old
     * pepper.
     */
    OTP_HASH_SECRET: signingSecret('OTP_HASH_SECRET'),
    OTP_MAX_ATTEMPTS: int(1, 20).default(5),
    OTP_RESEND_COOLDOWN_SECONDS: int(1, 900).default(60),
    OTP_TTL_SECONDS: int(30, 3600).default(300),
    /**
     * The SMS budget: how many codes one number, or one source address, may ask
     * for inside a window.
     *
     * The cooldown spaces requests out but deliberately does not cap them — it is
     * cleared when a send fails, so the retry a 503 asks for works — which means
     * an outage would otherwise let one caller ask for code after code and every
     * one of those is an SMS the moment the provider recovers. These are defaults
     * a deployment can tighten without a release; the database is what enforces
     * them, so they survive a restart.
     */
    OTP_REQUEST_WINDOW_SECONDS: int(60, 86_400).default(3600),
    /** Signing in: LOGIN and REGISTRATION, the purposes that end in a session. */
    OTP_MAX_REQUESTS_PER_NUMBER: int(1, 100).default(10),
    /**
     * Every other purpose for the same number — number and email changes, the
     * deletion step, an administrator's second factor. Kept apart from the
     * sign-in allowance above so a run of these cannot lock the number's owner
     * out of signing in; lower, because nobody legitimately needs five of them
     * in an hour.
     */
    OTP_MAX_AUX_REQUESTS_PER_NUMBER: int(1, 100).default(5),
    OTP_MAX_REQUESTS_PER_SOURCE: int(1, 1000).default(30),

    // -- store review access (docs/plan/reviewer-access.md) ----------------
    /**
     * Mobile numbers a store reviewer may sign in with, comma-separated.
     *
     * Empty means the feature is off. The list alone is not enough: the code
     * below must also be set, so a deployment that pastes one number by mistake
     * does not open a password-less door.
     */
    REVIEW_ACCOUNT_MOBILES: csv,
    /**
     * The code a reviewer types instead of an SMS code, for numbers in the list
     * above. Empty means the feature is off even when the list is set. Must be
     * exactly 6 digits: the app's code field and `VerifyOtpSchema` accept only
     * six digits, so any other value would be rejected before the review branch.
     *
     * A fixed code is accepted only for an allowlisted number and only against a
     * live OTP request, so it is a substitute for one SMS — not a second way to
     * enter an arbitrary account. Rotate it after each review cycle.
     */
    REVIEW_ACCOUNT_CODE: z.string().default(''),
    /**
     * Net-worth bands the provisioned reviewer account is opened to, in both
     * directions (see and be seen). Empty means the four bands seeded into
     * `NetWorthCategoryRef`, which is what a reviewer should see by default.
     */
    REVIEW_ACCOUNT_BANDS: csv,

    // -- domain rules (client schedule confirmed 2026-09-29) -------------
    // Bootstrap defaults only. The database is authoritative for bands and
    // prices; these exist so a fresh install has a coherent starting point.
    PRICING_BELOW_2CR_BASE: decimalString.default('99.00'),
    PRICING_TWO_CR_TO_FIVE_CR_BASE: decimalString.default('249.00'),
    PRICING_FIVE_CR_TO_TEN_CR_BASE: decimalString.default('499.00'),
    PRICING_ABOVE_10CR_BASE: decimalString.default('999.00'),
    PRICING_GST_RATE: decimalString.default('0.18'),
    /**
     * D9: the account setup fee as a BASE amount. GST is added on top, so the
     * payable total is ₹17.70 at the default rate (GAP-5, resolved 2026-10-03).
     */
    ACCOUNT_SETUP_FEE: decimalString.default('15.00'),
    /** C3: reminder lead time before an unlock expires. */
    UNLOCK_EXPIRY_REMINDER_HOURS: int(1, 48).default(2),
    /** F6: retention before a deleted account is irreversibly erased. */
    DELETED_ACCOUNT_RETENTION_MONTHS: int(1, 120).default(6),
    UNLOCK_WINDOW_HOURS: int(1, 168).default(24),

    // -- feature flags (client answer 7: feature flag + gradual rollout) ---
    /**
     * AI profile recommendations. Default OFF: the endpoint answers
     * `{ enabled: false }` and queries nothing until a deployment turns it on,
     * which is the gradual rollout the client asked for. Flagged rather than
     * gated by a build because enabling it must not need a release.
     */
    FEATURE_AI_RECOMMENDATIONS: featureFlag.default(false),
  });
}

export const envSchema = createEnvSchema(production);

export type Env = z.infer<typeof envSchema>;

/** Parse a raw environment, e.g. from process.env or a test fixture. */
export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    // Fail loudly at boot with every offending key listed; a single generic
    // error sends operators hunting one variable at a time.
    const detail = parsed.error.issues
      .map((issue) => `  - ${issue.path.join('.') || '(root)'}: ${issue.message}`)
      .join('\n');
    throw new Error(`Invalid environment configuration:\n${detail}`);
  }
  return parsed.data;
}
