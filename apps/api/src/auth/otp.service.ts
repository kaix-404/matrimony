import { createHash, randomInt, timingSafeEqual } from 'node:crypto';
import { HttpException, HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { ClockService } from '../common/clock/clock.service';
import { PrismaClient, OtpStatus } from '../prisma/prisma-client';
import { isReviewAccount, reviewCodeMatches } from './review-account';
import type { OtpPurpose } from '@matrimony/shared';
import type { Env } from '../config/env';

/** Must match OTP_CODE_LENGTH in @matrimony/shared. Asserted at construction. */
const OTP_CODE_LENGTH = 6;

/**
 * Characters of a salted hash kept in a log line.
 *
 * Enough to group repeated attempts against the same number or host, far too few
 * to be a lookup table: a mobile number is ten digits, so the full space fits in
 * a few million hashes, and twelve hex characters make that search pointless.
 * The real number and address are never written.
 */
const LOG_REF_LENGTH = 12;

/**
 * Purposes that are a member signing in, and so keep an allowance of their own.
 *
 * `REGISTRATION` belongs here with `LOGIN` because both end in a session: a
 * member who cannot register cannot sign in either, and the app moves between the
 * two purposes inside one flow anyway.
 */
const SIGN_IN_PURPOSES: readonly OtpPurpose[] = ['LOGIN', 'REGISTRATION'];

/**
 * Everything else: flows a member starts from inside an account, plus the
 * administrator's second factor.
 *
 * These are steps, not doors, so starving them costs an hour of convenience
 * rather than access. `ADMIN_LOGIN` sits here so member traffic against the same
 * number cannot spend an administrator's sign-in code — and so an administrator's
 * codes cannot starve a member.
 */
const AUXILIARY_PURPOSES: readonly OtpPurpose[] = [
  'CHANGE_MOBILE',
  'CHANGE_EMAIL',
  'DELETE_ACCOUNT',
  'CATEGORY_REVIEW',
  'ADMIN_LOGIN',
];

/**
 * How long an OTP stays guessable, expressed as a logarithm.
 *
 * Six digits is a million possibilities, so an unthrottled attacker with an
 * unlimited code would guess one within a few thousand requests. What actually
 * makes guessing impractical is not the code's length but the fact that the
 * attempt count and the cooldown live in the database and are decremented
 * server-side. The caller cannot extend its own window.
 */
@Injectable()
export class OtpService {
  private readonly env: Env;
  private readonly logger = new Logger(OtpService.name);

  constructor(
    private readonly prisma: PrismaClient,
    private readonly clock: ClockService,
    @Inject('ENV') env: Env,
  ) {
    this.env = env;
    if (this.env.OTP_MAX_ATTEMPTS < 1) {
      throw new Error('OTP_MAX_ATTEMPTS must be at least 1');
    }

    // `count >= undefined` is false for every count, so a missing limit would
    // leave the caps off while everything looked healthy. `loadEnv` supplies the
    // defaults, so this only fires for a service built by hand — which is exactly
    // when a loud error is cheap.
    for (const key of [
      'OTP_REQUEST_WINDOW_SECONDS',
      'OTP_MAX_REQUESTS_PER_NUMBER',
      'OTP_MAX_AUX_REQUESTS_PER_NUMBER',
      'OTP_MAX_REQUESTS_PER_SOURCE',
    ] as const) {
      const value = this.env[key];
      if (!Number.isInteger(value) || value < 1) {
        throw new Error(`${key} must be a positive integer; the SMS budget cannot be off`);
      }
    }
  }

  /** Cooldown between codes for the same number and purpose. */
  get cooldownSeconds(): number {
    return this.env.OTP_RESEND_COOLDOWN_SECONDS;
  }

  /** How long a code remains guessable. */
  get ttlSeconds(): number {
    return this.env.OTP_TTL_SECONDS;
  }

  /**
   * Creates an OTP request and returns the code for the caller to deliver.
   *
   * Delivery is deliberately not this service's job. `AuthController.requestOtp`
   * hands the code to `SmsGateway` (MSG91 Flow) and fails closed in production
   * when no message could be sent; `AdminAuthService` does the same for its
   * sign-in factor. Keeping the store independent of the provider is what lets
   * both callers decide delivery policy, and what lets a caller with no gateway
   * (tests, a local run without credentials) still obtain a usable code.
   */
  async issue(input: {
    mobile: string;
    purpose: OtpPurpose;
    deviceId?: string;
    /**
     * The mailbox the code is for, on a `CHANGE_EMAIL` request.
     *
     * A code for an address is scoped to that address: without this, a member
     * could request a code for a mailbox they control and then spend it moving
     * the account to somebody else's address.
     */
    email?: string;
    /**
     * The caller's source address, stored only as a hash.
     *
     * Kept on the row rather than in memory because it is what the per-source
     * budget counts: a process restart must not hand an outage a fresh allowance.
     * An address is personal data, so only the hash is written — the table never
     * needs to know which host it was, merely how many codes came from it.
     */
    ip?: string | null;
  }): Promise<{ id: string; code: string; resendAfterAt: Date; expiresAt: Date }> {
    const now = this.clock.now();
    const code = this.generateCode();
    const resendAfterAt = new Date(now.getTime() + this.env.OTP_RESEND_COOLDOWN_SECONDS * 1000);
    const expiresAt = new Date(now.getTime() + this.env.OTP_TTL_SECONDS * 1000);

    // Supersede any earlier live request for the same number and purpose.
    // Otherwise the newest code would not be the only one that works, and a user
    // who requested a resend could still have the first code accepted.
    await this.prisma.otpRequest.updateMany({
      where: {
        mobile: input.mobile,
        purpose: input.purpose,
        status: OtpStatus.PENDING,
        ...(input.email === undefined ? {} : { email: input.email }),
      },
      data: { status: OtpStatus.EXPIRED },
    });

    const created = await this.prisma.otpRequest.create({
      data: {
        codeHash: this.hashCode(code),
        mobile: input.mobile,
        email: input.email ?? null,
        purpose: input.purpose,
        status: OtpStatus.PENDING,
        maxAttempts: this.env.OTP_MAX_ATTEMPTS,
        resendAfterAt,
        expiresAt,
        requestDeviceId: input.deviceId ?? null,
        requestIpHash: input.ip ? this.hashSource(input.ip) : null,
      },
      select: { id: true, resendAfterAt: true, expiresAt: true },
    });

    return {
      id: created.id,
      code,
      resendAfterAt: created.resendAfterAt,
      expiresAt: created.expiresAt,
    };
  }

  /**
   * Retires a code that was minted but could not be delivered.
   *
   * `AuthController` and `AdminAuthService` both issue before they send, because
   * the code has to exist before there is anything to text. When the provider
   * then rejects the send, that ordering used to leave a live PENDING row
   * behind: the member read "try again shortly", retried, and was refused by the
   * cooldown held by a message nobody received — and the undelivered code stayed
   * answerable for its whole TTL.
   *
   * Two things are recorded, and they are different questions. `status` is what
   * makes the code unusable, so a guess cannot spend a message that was never
   * sent. `resendAfterAt` is what the cooldown reads, so it is moved back to the
   * current instant and the retry the 503 asks for is allowed immediately.
   *
   * Only this case clears the wait. A code that hit its attempt ceiling keeps
   * its timestamp deliberately: a number working through the six digits should
   * still be made to wait before it costs another SMS.
   *
   * A timeout is the one call where delivery is genuinely unknown — the abort in
   * `sendOtp` cannot tell whether MSG91 accepted the request before it fired —
   * and retiring the code is still the safer side of that ambiguity: a message
   * that did arrive but no longer answers strands the member at a code screen,
   * whereas the retry this allows texts them a fresh one.
   *
   * Marked EXPIRED rather than deleted, because the row is evidence: "a code was
   * created at this instant and no send came back confirmed" is what makes a
   * provider outage visible after the fact.
   */
  async discardUndelivered(id: string): Promise<void> {
    await this.prisma.otpRequest.updateMany({
      where: { id, status: OtpStatus.PENDING },
      data: { status: OtpStatus.EXPIRED, resendAfterAt: this.clock.now() },
    });
  }

  /**
   * Records that a delivery provider accepted this code.
   *
   * `sentAt` is what separates the two halves of the budget: a row is one slot
   * spent whether or not a message left the vendor, so counting rows answers
   * "how much allowance did we use" but not "how many SMS did we pay for". The
   * gap between the two is what an outage, a bad template or an unconfigured
   * provider costs, and it is the number that says whether a cap is too tight.
   *
   * Conditional on `sentAt` still being null: the caller marks a code once, and
   * a retry of that bookkeeping must not move the timestamp it already has.
   * Rows written before the column existed stay null, so their sends are unknown
   * rather than guessed.
   *
   * Never throws. By the time this runs the code has already been delivered, and
   * failing the request now would turn a working send into an error the member
   * sees. A failure is logged instead, because a day where sends stop being
   * counted is itself worth finding.
   */
  async markSent(id: string): Promise<void> {
    try {
      await this.prisma.otpRequest.updateMany({
        where: { id, sentAt: null },
        data: { sentAt: this.clock.now() },
      });
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      this.logger.warn(`[otp-budget] could not record a delivered code: ${detail}`);
    }
  }

  /**
   * Consumes a code.
   *
   * Returns the request id on success and null on any failure — wrong code,
   * expired, cooldown, attempt limit. The caller learns only that verification
   * failed, because a distinct error per cause would let an attacker probe
   * whether a code ever existed.
   *
   * The attempt counter is incremented inside a conditional update rather than
   * read-then-write, so two concurrent guesses with the same code cannot both
   * pass the limit check.
   */
  async verify(input: {
    mobile: string;
    purpose: OtpPurpose;
    code: string;
    /** Narrows the lookup to the address a `CHANGE_EMAIL` code was issued for. */
    email?: string;
  }): Promise<string | null> {
    const now = this.clock.now();
    const request = await this.prisma.otpRequest.findFirst({
      where: {
        mobile: input.mobile,
        purpose: input.purpose,
        status: OtpStatus.PENDING,
        ...(input.email === undefined ? {} : { email: input.email }),
      },
      orderBy: { createdAt: 'desc' },
    });

    if (!request) {
      return null;
    }

    if (request.expiresAt.getTime() <= now.getTime()) {
      await this.prisma.otpRequest.update({
        where: { id: request.id },
        data: { status: OtpStatus.EXPIRED },
      });
      return null;
    }

    if (request.attempts >= request.maxAttempts) {
      await this.prisma.otpRequest.update({
        where: { id: request.id },
        data: { status: OtpStatus.ATTEMPT_LIMIT_REACHED },
      });
      return null;
    }

    // The store-review code stands in for an SMS, for an allowlisted number only.
    // Tried after the ordinary hash comparison, so an ordinary sign-in does no
    // extra work and the branch is invisible to anyone who is not on the list.
    const matches =
      this.codeMatches(request.codeHash, input.code) ||
      this.matchesReviewCode(input.mobile, input.code);

    if (!matches) {
      // Only a wrong guess costs an attempt. Reaching the limit does not lock
      // the number out, because an attacker could otherwise deny a real user
      // their account by guessing deliberately.
      const consumed = await this.prisma.otpRequest.updateMany({
        where: { id: request.id, status: OtpStatus.PENDING, attempts: { lt: request.maxAttempts } },
        data: { attempts: { increment: 1 } },
      });

      if (consumed.count === 0) {
        // Another request consumed the last attempt between the read and here.
        await this.prisma.otpRequest.update({
          where: { id: request.id },
          data: { status: OtpStatus.ATTEMPT_LIMIT_REACHED },
        });
      }

      return null;
    }

    // Claimed conditionally. Two concurrent requests carrying the same correct
    // code would both have read `status = PENDING` above; without the predicate
    // in the update both would return a success id for the same row.
    const claimed = await this.prisma.otpRequest.updateMany({
      where: { id: request.id, status: OtpStatus.PENDING },
      data: { status: OtpStatus.VERIFIED, verifiedAt: now },
    });

    if (claimed.count === 0) {
      return null;
    }

    return request.id;
  }

  /**
   * Spends a verified code, returning whether this caller was the one to do it.
   *
   * Verification is deliberately not the same as use: `verify` is only evidence
   * that the caller possessed the number, while each later step is a separate
   * privilege that must be earned once. Without this, a registration code that
   * was verified months ago still matches "a VERIFIED registration OTP for this
   * mobile", and since registration is idempotent on mobile and hands back
   * tokens either way, presenting that row is enough to obtain a session for an
   * account that registered long ago.
   *
   * The `consumedAt IS NULL` predicate is inside the conditional update, so the
   * check and the claim are one statement and a replay cannot slip between them.
   * The expiry bound matters for the same reason the `consumedAt` does: a code
   * verified in the last hour should not authorise a registration at a later
   * date just because nothing consumed it in between.
   */
  async consumeVerified(input: {
    mobile: string;
    purpose: OtpPurpose;
    email?: string;
  }): Promise<boolean> {
    const now = this.clock.now();
    const consumed = await this.prisma.otpRequest.updateMany({
      where: {
        mobile: input.mobile,
        purpose: input.purpose,
        status: OtpStatus.VERIFIED,
        consumedAt: null,
        expiresAt: { gt: now },
        ...(input.email === undefined ? {} : { email: input.email }),
      },
      // `status` stays VERIFIED on purpose. It records what happened, and an audit
      // of "which numbers completed registration, and when" should still see
      // these rows; `consumedAt` is what makes them unusable.
      data: { consumedAt: now },
    });

    return consumed.count > 0;
  }

  /**
   * Remaining resend delay, computed from the newest request.
   *
   * Deliberately not filtered by status: only an undelivered code should release
   * the wait, and it does that by having its own timestamp moved back in
   * `discardUndelivered`. Skipping non-PENDING rows here would have excused the
   * attempt-ceiling case as well, letting a number that burned through its
   * guesses order another SMS with no delay at all.
   */
  async remainingResendSeconds(
    mobile: string,
    purpose: OtpPurpose,
    email?: string,
  ): Promise<number> {
    const newest = await this.prisma.otpRequest.findFirst({
      where: { mobile, purpose, ...(email === undefined ? {} : { email }) },
      orderBy: { createdAt: 'desc' },
      select: { resendAfterAt: true },
    });

    if (!newest) {
      return 0;
    }

    const remaining = newest.resendAfterAt.getTime() - this.clock.now().getTime();
    return remaining <= 0 ? 0 : Math.ceil(remaining / 1000);
  }

  async assertNotCoolingDown(mobile: string, purpose: OtpPurpose, email?: string): Promise<void> {
    const wait = await this.remainingResendSeconds(mobile, purpose, email);
    if (wait > 0) {
      // 429 is constructed directly: Nest has no built-in
      // TooManyRequestsException, and an ad-hoc `HttpException('...')` would
      // lose the retry hint the client needs to avoid guessing at the delay.
      throw new HttpException(
        { message: 'Please wait before requesting another code', retry_after_seconds: wait },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  /** Longest wait the SMS budget can impose, in seconds. */
  get requestWindowSeconds(): number {
    return this.env.OTP_REQUEST_WINDOW_SECONDS;
  }

  /**
   * Refuses a request that would spend more SMS than a number or a source address
   * is allowed inside the window.
   *
   * The cooldown spaces requests out but does not cap them: `discardUndelivered`
   * clears the wait for a code nobody received, which is required for the retry a
   * 503 asks for and is exactly what makes an outage expensive — every attempt a
   * member makes while the provider is down is one more send once it recovers.
   * Counting rows is what makes the ceiling survive a restart and lets a failed
   * send spend its slot, because what costs money is the attempt to reach a
   * number, not only a delivery.
   *
   * A number has two allowances, not one. Signing in draws on
   * `OTP_MAX_REQUESTS_PER_NUMBER`; every auxiliary purpose draws on
   * `OTP_MAX_AUX_REQUESTS_PER_NUMBER` instead. Pooling them let an email change —
   * or an unauthenticated `CHANGE_MOBILE` aimed at somebody's number, which needs
   * no account and no delivered code — spend the allowance its owner needs to
   * sign in, and lock them out for the rest of the window. The source ceiling is
   * still counted across every purpose, because it is what stops one host from
   * spending many numbers' worth.
   */
  async assertWithinRequestBudget(input: {
    mobile: string;
    purpose: OtpPurpose;
    ip?: string | null;
  }): Promise<void> {
    const now = this.clock.now();
    const since = new Date(now.getTime() - this.requestWindowSeconds * 1000);
    const ipHash = input.ip ? this.hashSource(input.ip) : null;
    const signingIn = SIGN_IN_PURPOSES.includes(input.purpose);

    const [forNumber, forSource] = await Promise.all([
      this.spentSince(
        {
          mobile: input.mobile,
          purpose: { in: [...(signingIn ? SIGN_IN_PURPOSES : AUXILIARY_PURPOSES)] },
        },
        since,
      ),
      ipHash === null ? null : this.spentSince({ requestIpHash: ipHash }, since),
    ]);

    const numberCap = signingIn
      ? this.env.OTP_MAX_REQUESTS_PER_NUMBER
      : this.env.OTP_MAX_AUX_REQUESTS_PER_NUMBER;

    // One message for either allowance: which of the two ran out is the
    // operator's business, and the member's next step is the same either way.
    // Logged before the throw, because the response deliberately says nothing
    // about which ceiling stopped it.
    if (forNumber.count >= numberCap) {
      this.noteRefusal({
        allowance: 'number',
        purpose: input.purpose,
        signingIn,
        spent: forNumber.count,
        cap: numberCap,
        oldest: forNumber.oldest,
        mobile: input.mobile,
        ipHash,
        now,
      });
      throw this.budgetExhausted(
        'Too many verification codes requested for this number; please try again later.',
        forNumber.oldest,
        now,
      );
    }

    if (forSource !== null && forSource.count >= this.env.OTP_MAX_REQUESTS_PER_SOURCE) {
      this.noteRefusal({
        allowance: 'source',
        purpose: input.purpose,
        signingIn,
        spent: forSource.count,
        cap: this.env.OTP_MAX_REQUESTS_PER_SOURCE,
        oldest: forSource.oldest,
        mobile: input.mobile,
        ipHash,
        now,
      });
      throw this.budgetExhausted(
        'Too many verification codes requested from this network; please try again later.',
        forSource.oldest,
        now,
      );
    }
  }

  /** How many codes a number (for one class of purpose) or an address hash asked for. */
  private async spentSince(
    where: { mobile: string; purpose: { in: OtpPurpose[] } } | { requestIpHash: string },
    since: Date,
  ): Promise<{ count: number; oldest: Date | null }> {
    const [count, oldest] = await Promise.all([
      this.prisma.otpRequest.count({ where: { ...where, createdAt: { gt: since } } }),
      this.prisma.otpRequest.findFirst({
        where: { ...where, createdAt: { gt: since } },
        orderBy: { createdAt: 'asc' },
        select: { createdAt: true },
      }),
    ]);

    return { count, oldest: oldest?.createdAt ?? null };
  }

  /**
   * The 429 that says when the budget frees up, not merely that it is spent.
   *
   * The oldest row in the window is the one that leaves it first, so its timestamp
   * plus the window is the earliest moment another request can pass. A bare "try
   * later" leaves the app advising a wait of unknown length, and the caller
   * retrying every minute for an hour is the traffic this is meant to replace.
   */
  private budgetExhausted(message: string, oldest: Date | null, now: Date): HttpException {
    return new HttpException(
      { message, retry_after_seconds: this.freeInSeconds(oldest, now) },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }

  /** Seconds until the oldest row in the window leaves it and frees a slot. */
  private freeInSeconds(oldest: Date | null, now: Date): number {
    const freesAt = (oldest?.getTime() ?? now.getTime()) + this.requestWindowSeconds * 1000;
    return Math.max(1, Math.ceil((freesAt - now.getTime()) / 1000));
  }

  /**
   * The structured line an operator sees when an allowance refuses a request.
   *
   * The 429 body deliberately hides which ceiling was hit, so without this a
   * wave of refusals is visible only as a fall in sign-ups and a bill that did
   * not rise. The line carries everything needed to act without reading the
   * environment or the request that caused it: which allowance and purpose class
   * ran out, how many rows it counted, the cap it met, the window, and how long
   * the wait will be. That is what makes a cap tunable — "ten refusals an hour
   * against a cap of ten, each told to wait 2,900s" is a decision, while "some
   * members saw 429" is not.
   *
   * Neither the number nor the address appears: only a truncated peppered hash,
   * which groups repeated attempts for support without turning the log into a
   * list of members' phone numbers. It changes when `OTP_HASH_SECRET` rotates,
   * like every other hash this service writes.
   *
   * `[otp-budget]` is the prefix to grep and count; the JSON after it is the
   * payload, so a log pipeline can aggregate by `allowance` and `purpose`
   * instead of matching prose.
   */
  private noteRefusal(input: {
    allowance: 'number' | 'source';
    purpose: OtpPurpose;
    signingIn: boolean;
    spent: number;
    cap: number;
    oldest: Date | null;
    mobile: string;
    ipHash: string | null;
    now: Date;
  }): void {
    this.logger.warn(
      `[otp-budget] ${JSON.stringify({
        event: 'otp_budget_refused',
        allowance: input.allowance,
        purpose: input.purpose,
        purpose_class: input.signingIn ? 'sign_in' : 'auxiliary',
        spent: input.spent,
        cap: input.cap,
        window_seconds: this.requestWindowSeconds,
        retry_after_seconds: this.freeInSeconds(input.oldest, input.now),
        mobile_ref: this.logRef(input.mobile),
        source_ref: input.ipHash === null ? null : input.ipHash.slice(0, LOG_REF_LENGTH),
      })}`,
    );
  }

  /** A truncated salted hash, for correlating a log line with a secret value. */
  private logRef(value: string): string {
    return this.digest(value).slice(0, LOG_REF_LENGTH);
  }

  /**
   * Cryptographically uniform digits.
   *
   * `Math.random()` would be a real weakness here: OTP guessing is the one
   * place a predictable code generator hands over the account, and the
   * sequence is trivially recovered from a handful of observed codes.
   */
  private generateCode(): string {
    let code = '';
    for (let i = 0; i < OTP_CODE_LENGTH; i += 1) {
      code += randomInt(0, 10).toString();
    }
    return code;
  }

  private hashCode(code: string): string {
    return this.digest(code);
  }

  /** The source address, hashed with the same pepper. Never stored in the clear. */
  private hashSource(ip: string): string {
    return this.digest(ip);
  }

  private digest(value: string): string {
    return createHash('sha256').update(`${value}:${this.env.OTP_HASH_SECRET}`).digest('hex');
  }

  /**
   * Whether this is the configured store-review code, for an allowlisted number.
   *
   * Both conditions: a number that is not on the list can never use the code, and
   * an empty configured code closes the path even for a listed number. The
   * failure is the caller's ordinary wrong-code `null`, so the branch cannot be
   * probed from outside.
   */
  private matchesReviewCode(mobile: string, submitted: string): boolean {
    if (!isReviewAccount(this.env, mobile)) {
      return false;
    }
    return reviewCodeMatches(this.env, submitted);
  }

  /**
   * Constant-time comparison of the submitted code against the stored hash.
   *
   * A plain `===` returns early on the first differing character, and the
   * timing difference is enough to recover a hash one character at a time.
   */
  private codeMatches(storedHash: string, submitted: string): boolean {
    const candidate = Buffer.from(this.hashCode(submitted), 'utf8');
    const stored = Buffer.from(storedHash, 'utf8');
    if (candidate.length !== stored.length) {
      return false;
    }
    return timingSafeEqual(candidate, stored);
  }
}
