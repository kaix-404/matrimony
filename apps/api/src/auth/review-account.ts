import { createHash, timingSafeEqual } from 'node:crypto';
import type { Env } from '../config/env';

/**
 * Store-review access, shared by the three places that need the same answer.
 *
 * Both stores refuse an app a reviewer cannot enter, and entering this one today
 * needs three things a reviewer does not have: an Indian mobile that receives
 * SMS, an Aadhaar to verify against, and ₹17.70. `docs/plan/reviewer-access.md`
 * is the decision; this module is the part of it that decides whether a given
 * number and code are the review path at all.
 *
 * The rule is deliberately narrow: a number on the allowlist *and* a non-empty
 * configured code. Either alone leaves the path closed, so a deployment cannot
 * open it by setting one variable by accident, and every ordinary registration,
 * sign-in and discovery query is untouched.
 */

/** The four bands seeded into `NetWorthCategoryRef`, in the client's order. */
export const REVIEW_DEFAULT_BANDS: readonly string[] = [
  'BELOW_2CR',
  'TWO_CR_TO_FIVE_CR',
  'FIVE_CR_TO_TEN_CR',
  'ABOVE_10CR',
];

/**
 * What the app is told when no SMS left the building for a reviewer.
 *
 * Says the code to use instead, because the reviewer has one in the store review
 * notes; it is only ever attached to a response for an allowlisted number.
 */
export const REVIEW_DELIVERY_WARNING =
  'No message was sent. Use the review access code from the store review notes.';

/** The three settings the review path reads. Kept structural so tests can lie. */
export type ReviewAccountEnv = Pick<
  Env,
  'REVIEW_ACCOUNT_MOBILES' | 'REVIEW_ACCOUNT_CODE' | 'REVIEW_ACCOUNT_BANDS'
>;

/**
 * Allowlisted numbers.
 *
 * Read defensively (`?? []`) because services are also built by hand in tests
 * and in boot helpers that do not carry every key; an undefined list must mean
 * "off", never a crash at the sign-in screen.
 */
export function reviewAccountMobiles(env: ReviewAccountEnv): string[] {
  return env.REVIEW_ACCOUNT_MOBILES ?? [];
}

/** Whether this number may use the review path at all. */
export function isReviewAccountMobile(env: ReviewAccountEnv, mobile: string): boolean {
  return reviewAccountMobiles(env).includes(mobile);
}

/**
 * Whether the review path is open: an allowlisted number and a code that is set.
 *
 * One function rather than two exported checks at each call site, so the SMS
 * route, the verify branch and provisioning cannot disagree about what "off"
 * means.
 */
export function isReviewAccount(env: ReviewAccountEnv, mobile: string): boolean {
  if ((env.REVIEW_ACCOUNT_CODE ?? '').length === 0) return false;
  return isReviewAccountMobile(env, mobile);
}

/**
 * Constant-time comparison against the configured review code.
 *
 * Both sides are hashed first so the comparison is over equal-length buffers
 * whatever the caller typed — a length-dependent early return is what lets a
 * secret be recovered one character at a time.
 */
export function reviewCodeMatches(env: ReviewAccountEnv, submitted: string): boolean {
  const expected = env.REVIEW_ACCOUNT_CODE ?? '';
  if (expected.length === 0) return false;

  const candidate = createHash('sha256').update(submitted).digest();
  const configured = createHash('sha256').update(expected).digest();
  return timingSafeEqual(candidate, configured);
}

/**
 * Bands the provisioned account is opened to, in both directions.
 *
 * Empty configuration means all four, because a reviewer who registered in one
 * band would otherwise see only the three demo profiles in it — which is not a
 * review of the product, it is a review of one band.
 */
export function reviewAccountBands(env: ReviewAccountEnv): string[] {
  const configured = env.REVIEW_ACCOUNT_BANDS ?? [];
  return configured.length > 0 ? configured : [...REVIEW_DEFAULT_BANDS];
}
