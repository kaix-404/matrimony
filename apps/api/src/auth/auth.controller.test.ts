import { HttpException, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { SMS_UNAVAILABLE_CODE } from '@matrimony/shared';
import { AuthController } from './auth.controller';
import { OtpService } from './otp.service';
import { FrozenClock } from '../common/clock/clock.service';
import { OtpStatus } from '../prisma/prisma-client';
import { createFakeOtpTable } from '../testing/fake-otp-table';
import type { Env } from '../config/env';

/**
 * OTP verification routing — the branch that decides which purpose signs in.
 *
 * Two of the four purposes are steps in a flow rather than sign-ins, and the
 * difference is invisible in the response unless a test pins it. The
 * DELETE_ACCOUNT branch is the one that matters most: before section 21 it did
 * not exist, so a re-authentication code was consumed by `/otp/verify` and
 * sign-in was attempted for an account whose next request deletes it. The
 * caller would have arrived at the deletion endpoint with no code left to
 * spend — a 401 on the one endpoint the flow exists for.
 */

interface Fixture {
  controller: AuthController;
  consume: jest.Mock;
  signIn: jest.Mock;
  recordFailure: jest.Mock;
  verifyOtp: jest.Mock;
  review: { isReviewAccount: jest.Mock; provision: jest.Mock };
}

function makeController(
  opts: { verified?: boolean; signInResult?: unknown; reviewAccount?: boolean } = {},
): Fixture {
  const consume = jest.fn().mockResolvedValue(true);
  const signIn = jest.fn().mockResolvedValue(opts.signInResult ?? null);
  const recordFailure = jest.fn().mockResolvedValue(undefined);
  const verifyOtp = jest.fn().mockResolvedValue(opts.verified ?? true);

  const otp = { verify: verifyOtp, consumeVerified: consume };
  const auth = { signIn, recordFailedSignInForMobile: recordFailure };

  const sms = {
    configured: true,
    sendOtp: jest.fn().mockResolvedValue({ providerMessageId: null }),
  };
  const review = {
    isReviewAccount: jest.fn().mockReturnValue(opts.reviewAccount ?? false),
    provision: jest.fn().mockResolvedValue(false),
  };
  return {
    controller: new AuthController(
      otp as never,
      {} as never,
      {} as never,
      auth as never,
      {} as never,
      sms as never,
      {} as never,
      review as never,
    ),
    consume,
    signIn,
    recordFailure,
    verifyOtp,
    review,
  };
}

const code = (purpose: string) => ({ mobile: '9876543210', code: '123456', purpose });

describe('AuthController.verifyOtp', () => {
  it('spends the code and signs in for an ordinary sign-in', async () => {
    const { controller, consume, signIn } = makeController({
      signInResult: { access_token: 'a' },
    });

    const result = await controller.verifyOtp(code('LOGIN') as never);

    expect(consume).toHaveBeenCalledWith({ mobile: '9876543210', purpose: 'LOGIN' });
    expect(signIn).toHaveBeenCalledWith('9876543210');
    expect(result.verified).toBe(true);
    expect(result.tokens).toEqual({ access_token: 'a' });
  });

  it('returns verified without tokens when the number has no account', async () => {
    const { controller, signIn } = makeController({ signInResult: null });

    const result = await controller.verifyOtp(code('LOGIN') as never);

    // The response must not distinguish "wrong number" from "no account", so
    // this cannot be used to enumerate users.
    expect(signIn).toHaveBeenCalled();
    expect(result).toEqual({ verified: true });
  });

  it('leaves the registration code unspent for /auth/register to consume', async () => {
    const { controller, consume, signIn } = makeController();

    const result = await controller.verifyOtp(code('REGISTRATION') as never);

    expect(result).toEqual({ verified: true, registration_required: true });
    expect(consume).not.toHaveBeenCalled();
    expect(signIn).not.toHaveBeenCalled();
  });

  it('leaves the deletion code unspent and refuses to sign in', async () => {
    const { controller, consume, signIn } = makeController();

    const result = await controller.verifyOtp(code('DELETE_ACCOUNT') as never);

    // The regression this branch exists to prevent. Spending the code here
    // means AccountDeletionService finds nothing to consume and answers 401 to
    // a caller who did everything right; signing in would mint a session for
    // an account whose very next request deletes it.
    expect(result).toEqual({ verified: true });
    expect(result).not.toHaveProperty('tokens');
    expect(consume).not.toHaveBeenCalled();
    expect(signIn).not.toHaveBeenCalled();
  });

  it('records the failure but never spends or signs in on a wrong code', async () => {
    const { controller, consume, signIn, recordFailure } = makeController({ verified: false });

    const result = await controller.verifyOtp(code('DELETE_ACCOUNT') as never);

    expect(result).toEqual({ verified: false });
    expect(consume).not.toHaveBeenCalled();
    expect(signIn).not.toHaveBeenCalled();
    // Counted, because a wrong code against a delete endpoint is somebody
    // working through the six digits, and leaving it uncounted would make the
    // re-authentication step a free oracle.
    expect(recordFailure).toHaveBeenCalledWith('9876543210');
  });

  it('does not count a failed registration code as a failed sign-in', async () => {
    const { controller, recordFailure } = makeController({ verified: false });

    await controller.verifyOtp(code('REGISTRATION') as never);

    // Otherwise anyone could lock a number out of ever registering by sending
    // bad codes to it.
    expect(recordFailure).not.toHaveBeenCalled();
  });

  it('provisions the account when a reviewer signs in successfully', async () => {
    const { controller, review } = makeController({
      signInResult: { access_token: 'a' },
      reviewAccount: true,
    });

    await controller.verifyOtp(code('LOGIN') as never);

    expect(review.provision).toHaveBeenCalledWith('9876543210');
  });

  it('provisions nobody when the number has no account yet', async () => {
    // A first-time reviewer lands here: the code verified, `signIn` found no
    // account, and the app sends them to register. Provisioning before the row
    // exists would have nothing to provision.
    const { controller, review } = makeController({ signInResult: null, reviewAccount: true });

    await controller.verifyOtp(code('LOGIN') as never);

    expect(review.provision).not.toHaveBeenCalled();
  });
});

describe('AuthController.register', () => {
  it('refuses when no registration code was spent', async () => {
    const otp = { consumeVerified: jest.fn().mockResolvedValue(false) };
    const controller = new AuthController(
      otp as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { configured: true, sendOtp: jest.fn() } as never,
      {} as never,
      { isReviewAccount: () => false, provision: jest.fn() } as never,
    );

    await expect(
      controller.register({
        mobile: '9876543210',
        networth_category: 'TWO_CR_TO_FIVE_CR',
      } as never),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });
});

/**
 * Which of the three delivery branches runs.
 *
 * The branch used to key off NODE_ENV alone, so development never touched the
 * provider and a local run could not tell a wired-up gateway from an empty one.
 * Delivery is now decided by whether MSG91 is configured, and NODE_ENV only
 * decides whether the escape hatches exist: development may echo the code when
 * a gateway is missing or rejects the send, production may do neither. Those
 * two rules are invisible in the response unless a test pins each combination.
 */
describe('AuthController.requestOtp', () => {
  const originalNodeEnv = process.env.NODE_ENV;
  const body = { mobile: '9876543210', purpose: 'REGISTRATION' };

  afterEach(() => {
    process.env.NODE_ENV = originalNodeEnv;
  });

  function makeRequestOtpController(opts: { configured?: boolean; reviewAccount?: boolean } = {}) {
    const sendOtp = jest
      .fn()
      .mockResolvedValue({ providerMessageId: 'msg-1', reportedZeroBalance: false });
    const otp = {
      assertWithinRequestBudget: jest.fn().mockResolvedValue(undefined),
      assertNotCoolingDown: jest.fn().mockResolvedValue(undefined),
      issue: jest.fn().mockResolvedValue({
        id: 'otp-1',
        code: '434578',
        resendAfterAt: new Date('2026-10-25T12:01:00Z'),
        expiresAt: new Date('2026-10-25T12:06:00Z'),
      }),
      discardUndelivered: jest.fn().mockResolvedValue(undefined),
      // Part of the delivery path since accepted sends started being counted.
      markSent: jest.fn().mockResolvedValue(undefined),
      cooldownSeconds: 60,
      ttlSeconds: 300,
    };

    const review = {
      isReviewAccount: jest.fn().mockReturnValue(opts.reviewAccount ?? false),
      provision: jest.fn().mockResolvedValue(false),
    };
    const controller = new AuthController(
      otp as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { configured: opts.configured ?? true, sendOtp } as never,
      {} as never,
      review as never,
    );

    return { controller, sendOtp, otp, review };
  }

  it('sends through MSG91 when the gateway is configured, without echoing the code', async () => {
    process.env.NODE_ENV = 'development';
    const { controller, sendOtp, otp } = makeRequestOtpController({ configured: true });

    const result = await controller.requestOtp(body as never);

    expect(sendOtp).toHaveBeenCalledWith({ mobile: '9876543210', code: '434578' });
    expect(result.dev_code).toBeUndefined();
    // Marked on the code that was delivered, which is what the daily send count
    // reads; the attempt was already counted when the code was minted.
    expect(otp.markSent).toHaveBeenCalledWith('otp-1');
  });

  it('echoes the code in development when no gateway is configured', async () => {
    process.env.NODE_ENV = 'development';
    const { controller, sendOtp } = makeRequestOtpController({ configured: false });

    const result = await controller.requestOtp(body as never);

    expect(sendOtp).not.toHaveBeenCalled();
    expect(result.dev_code).toBe('434578');
  });

  it('echoes the code when the provider rejects the send in development', async () => {
    process.env.NODE_ENV = 'development';
    const { controller, sendOtp } = makeRequestOtpController({ configured: true });
    sendOtp.mockRejectedValue(new Error('MSG91 rejected the send (HTTP 400)'));

    const result = await controller.requestOtp(body as never);

    expect(result.dev_code).toBe('434578');
  });

  it('answers an unconfigured gateway in production with the same coded 503, not a 401', async () => {
    process.env.NODE_ENV = 'production';
    const { controller, sendOtp } = makeRequestOtpController({ configured: false });

    // A 401 is what the app renders as "sign in again", which is the wrong
    // advice for a member whose number is fine and whose provider is not
    // configured. This branch must be indistinguishable from a rejected send.
    const error = (await controller.requestOtp(body as never).catch((e: unknown) => e)) as
      ServiceUnavailableException | undefined;
    expect(error).toBeInstanceOf(ServiceUnavailableException);
    expect(error?.getResponse()).toMatchObject({
      code: SMS_UNAVAILABLE_CODE,
      statusCode: 503,
    });
    expect(error).not.toHaveProperty('dev_code');
    expect(sendOtp).not.toHaveBeenCalled();
  });

  it('never echoes the code in production when the send was rejected', async () => {
    process.env.NODE_ENV = 'production';
    const { controller, sendOtp } = makeRequestOtpController({ configured: true });
    sendOtp.mockRejectedValue(new Error('MSG91 rejected the send (HTTP 400)'));

    const result = await controller.requestOtp(body as never).catch((e: unknown) => e);

    // Whatever the cause, a production caller must not receive a code that was
    // never texted to the number.
    expect(result).not.toHaveProperty('dev_code');
    expect(result).toBeInstanceOf(ServiceUnavailableException);
  });

  it('answers any failed send in production with a coded 503 rather than a bare 500', async () => {
    process.env.NODE_ENV = 'production';
    const { controller, sendOtp } = makeRequestOtpController({ configured: true });
    sendOtp.mockRejectedValue(new Error('MSG91 rejected the send (HTTP 400)'));

    // The app can only show copy a person can act on if it can tell "no code
    // was sent" from an outage, so the code is the contract here.
    const error = (await controller.requestOtp(body as never).catch((e: unknown) => e)) as
      ServiceUnavailableException | undefined;
    expect(error).toBeInstanceOf(ServiceUnavailableException);
    expect(error?.getResponse()).toMatchObject({
      code: SMS_UNAVAILABLE_CODE,
      statusCode: 503,
    });
  });

  it('keeps the vendor diagnostic out of what a production caller is told', async () => {
    process.env.NODE_ENV = 'production';
    const { controller, sendOtp } = makeRequestOtpController({ configured: true });
    sendOtp.mockRejectedValue(new Error('MSG91 rejected the send: invalid template 6acb8fd6'));

    const error = (await controller.requestOtp(body as never).catch((e: unknown) => e)) as
      ServiceUnavailableException | undefined;
    const response = JSON.stringify(error?.getResponse() ?? {});

    // "Recharge the MSG91 wallet" is for an operator reading logs, not for a
    // stranger's phone screen.
    expect(response).not.toMatch(/MSG91|credit|wallet|recharge|template/i);
  });

  it('echoes the code in development, with a warning, when the send failed', async () => {
    process.env.NODE_ENV = 'development';
    const { controller, sendOtp } = makeRequestOtpController({ configured: true });
    sendOtp.mockRejectedValue(new Error('MSG91 rejected the send (HTTP 400)'));

    const result = await controller.requestOtp(body as never);

    // The code is echoed so the developer is not stuck; the warning is what
    // stops that echo from looking like a delivered SMS — the exact blind spot
    // that let a broken send path stay invisible.
    expect(result.dev_code).toBe('434578');
    expect(result.delivery_warning).toMatch(/no message was sent/i);
  });

  it('adds no delivery warning when the send succeeded', async () => {
    process.env.NODE_ENV = 'development';
    const { controller } = makeRequestOtpController({ configured: true });

    const result = await controller.requestOtp(body as never);

    expect(result.delivery_warning).toBeUndefined();
  });

  it('does not warn on the frontend when MSG91 accepted the send but reports no balance', async () => {
    process.env.NODE_ENV = 'development';
    const { controller, sendOtp } = makeRequestOtpController({ configured: true });
    sendOtp.mockResolvedValue({ providerMessageId: 'req-1', reportedZeroBalance: true });

    const result = await controller.requestOtp(body as never);

    // The zero-balance reading is advisory and known to be unreliable for this
    // account, so it no longer surfaces as a user-facing delivery warning.
    expect(sendOtp).toHaveBeenCalled();
    expect(result.delivery_warning).toBeUndefined();
  });

  it('warns an allowlisted review number instead of answering 503 when no SMS can be sent', async () => {
    process.env.NODE_ENV = 'production';
    const { controller, otp, sendOtp } = makeRequestOtpController({
      configured: false,
      reviewAccount: true,
    });

    const result = await controller.requestOtp({ mobile: '9000000099', purpose: 'LOGIN' } as never);

    // The reviewer has a code in the review notes, so an unconfigured provider is
    // not a dead end — but the row is still minted, because that code answers it.
    expect(otp.issue).toHaveBeenCalled();
    expect(result.dev_code).toBeUndefined();
    expect(result.delivery_warning).toMatch(/review access code/i);
    expect(sendOtp).not.toHaveBeenCalled();
  });

  it('keeps a rejected send usable for a review number and never discards its row', async () => {
    process.env.NODE_ENV = 'production';
    const { controller, otp, sendOtp } = makeRequestOtpController({
      configured: true,
      reviewAccount: true,
    });
    sendOtp.mockRejectedValue(new Error('MSG91 rejected the send (HTTP 400)'));

    const result = await controller.requestOtp({ mobile: '9000000099', purpose: 'LOGIN' } as never);

    expect(result.delivery_warning).toMatch(/review access code/i);
    // The regression this guards: discarding the row would expire the only code
    // the reviewer can answer, turning a send outage into a locked door.
    expect(otp.discardUndelivered).not.toHaveBeenCalled();
  });

  it('still answers 503 when the number is not on the review allowlist', async () => {
    process.env.NODE_ENV = 'production';
    const { controller } = makeRequestOtpController({ configured: false });

    await expect(controller.requestOtp(body as never)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });
});

/**
 * What a failed send leaves behind.
 *
 * The 503 tells the member to try again shortly, so the row minted before the
 * send must not then refuse that retry. These tests drive the real `OtpService`
 * against the in-memory table rather than a mock of it: the point is the
 * cooldown check itself, and a mocked `assertNotCoolingDown` would always let
 * the second call through, which is exactly the bug.
 *
 * The budget is the other half of that bargain: the retry is allowed, and
 * bounded. Releasing the cooldown without a ceiling turns an outage into
 * unlimited sends the moment the provider recovers.
 */
describe('AuthController.requestOtp after a failed send', () => {
  const originalNodeEnv = process.env.NODE_ENV;
  const body = { mobile: '9876543210', purpose: 'REGISTRATION' } as never;
  const env = {
    OTP_HASH_SECRET: 'test-otp-pepper',
    OTP_MAX_ATTEMPTS: 3,
    OTP_RESEND_COOLDOWN_SECONDS: 60,
    OTP_TTL_SECONDS: 300,
    OTP_REQUEST_WINDOW_SECONDS: 3600,
    OTP_MAX_REQUESTS_PER_NUMBER: 10,
    OTP_MAX_AUX_REQUESTS_PER_NUMBER: 5,
    OTP_MAX_REQUESTS_PER_SOURCE: 30,
    NODE_ENV: 'production',
  } as Env;

  afterEach(() => {
    process.env.NODE_ENV = originalNodeEnv;
  });

  function makeController(opts: { configured?: boolean; budget?: Partial<Env> } = {}) {
    const clock = new FrozenClock(new Date('2026-03-01T10:00:00Z'));
    const store = createFakeOtpTable({ now: () => clock.now() });
    const otp = new OtpService({ otpRequest: store } as never, clock, {
      ...env,
      ...opts.budget,
    });
    const sendOtp = jest
      .fn()
      .mockResolvedValue({ providerMessageId: 'msg-1', reportedZeroBalance: false });

    const controller = new AuthController(
      otp,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { configured: opts.configured ?? true, sendOtp } as never,
      {} as never,
      { isReviewAccount: () => false, provision: jest.fn() } as never,
    );

    return { controller, sendOtp, store };
  }

  it('accepts the immediate retry, with the undelivered code retired and its cooldown gone', async () => {
    process.env.NODE_ENV = 'production';
    const { controller, sendOtp, store } = makeController();
    sendOtp.mockRejectedValueOnce(new Error('MSG91 rejected the send (HTTP 400)'));

    await expect(controller.requestOtp(body)).rejects.toBeInstanceOf(ServiceUnavailableException);
    // The row survives as evidence, but nothing can answer to it.
    expect(store.rows).toHaveLength(1);
    expect(store.rows[0].status).toBe(OtpStatus.EXPIRED);

    const retry = await controller.requestOtp(body);

    // The second call is the whole point: it runs through the same cooldown
    // check that used to answer 429, and it reaches the provider.
    expect(sendOtp).toHaveBeenCalledTimes(2);
    expect(retry.dev_code).toBeUndefined();
    expect(retry.resend_after_seconds).toBe(60);
    expect(store.rows.filter((row) => row.status === OtpStatus.PENDING)).toHaveLength(1);

    // Only the code the provider accepted is marked as sent. The failed one is an
    // attempt that cost a slot, and counting it as a send would make the day's
    // two numbers agree when they do not.
    expect(store.rows[0]!.sentAt).toBeNull();
    expect(store.rows[1]!.sentAt).toBeInstanceOf(Date);
  });

  it('writes no code at all when the gateway is unconfigured in production', async () => {
    process.env.NODE_ENV = 'production';
    const { controller, sendOtp, store } = makeController({ configured: false });

    await expect(controller.requestOtp(body)).rejects.toBeInstanceOf(ServiceUnavailableException);

    // Nothing was minted, so there is no undelivered code to leak and no cooldown
    // for the retry the response asks for.
    expect(sendOtp).not.toHaveBeenCalled();
    expect(store.rows).toHaveLength(0);
  });

  it('caps what an outage can cost, though every retry passes the released cooldown', async () => {
    process.env.NODE_ENV = 'production';
    const { controller, sendOtp, store } = makeController({
      budget: { OTP_MAX_REQUESTS_PER_NUMBER: 2, OTP_REQUEST_WINDOW_SECONDS: 3600 },
    });
    sendOtp.mockRejectedValue(new Error('MSG91 rejected the send (HTTP 400)'));

    // Two retries get through the cooldown the failed sends released, which is
    // what the 503 promised them.
    await expect(controller.requestOtp(body, '203.0.113.7')).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    await expect(controller.requestOtp(body, '203.0.113.7')).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(sendOtp).toHaveBeenCalledTimes(2);

    // The third is refused before the provider is asked again, so the member's
    // patience cannot be turned into unbounded sends.
    const refused = (await controller
      .requestOtp(body, '203.0.113.7')
      .catch((caught: unknown) => caught)) as HttpException;
    expect(refused.getStatus()).toBe(429);
    expect((refused.getResponse() as { message: string }).message).toMatch(/this number/i);
    expect(sendOtp).toHaveBeenCalledTimes(2);
    expect(store.rows).toHaveLength(2);

    // The source is on those rows, hashed, because that is what the per-source
    // ceiling counts.
    expect(String(store.rows[0].requestIpHash)).toMatch(/^[0-9a-f]{64}$/);
    expect(String(store.rows[0].requestIpHash)).not.toContain('203.0.113.7');
  });
});

/**
 * The email code spends the same allowance as the SMS one.
 *
 * Its rows were always written against the account's own number, so the login
 * path already counted them; what was missing was the check on the route that
 * wrote them, which could therefore mint codes without limit while still eating
 * into the number's allowance elsewhere.
 */
describe('AuthController.requestEmailOtp', () => {
  const env = {
    OTP_HASH_SECRET: 'test-otp-pepper',
    OTP_MAX_ATTEMPTS: 3,
    OTP_RESEND_COOLDOWN_SECONDS: 60,
    OTP_TTL_SECONDS: 300,
    OTP_REQUEST_WINDOW_SECONDS: 3600,
    OTP_MAX_REQUESTS_PER_NUMBER: 10,
    OTP_MAX_AUX_REQUESTS_PER_NUMBER: 5,
    OTP_MAX_REQUESTS_PER_SOURCE: 30,
  } as Env;
  const ACCOUNT = { id: 'user_1', mobile: '9876543210', email: 'old@example.com' };
  const claims = { sub: ACCOUNT.id } as never;

  function makeEmailController(opts: { budget?: Partial<Env>; emailConfigured?: boolean } = {}) {
    const clock = new FrozenClock(new Date('2026-03-01T10:00:00Z'));
    const store = createFakeOtpTable({ now: () => clock.now() });
    const otp = new OtpService({ otpRequest: store } as never, clock, {
      ...env,
      ...opts.budget,
    });
    const findUnique = jest.fn().mockResolvedValue(ACCOUNT);
    const sendOtp = jest.fn().mockResolvedValue({ providerMessageId: 'mail_1' });

    const controller = new AuthController(
      otp,
      {} as never,
      {} as never,
      {} as never,
      { user: { findUnique } } as never,
      { configured: false, sendOtp: jest.fn() } as never,
      { configured: opts.emailConfigured ?? false, sendOtp } as never,
      { isReviewAccount: () => false, provision: jest.fn() } as never,
    );

    return { controller, store, findUnique, sendOtp, otp };
  }

  it("spends the account number's allowance and records the caller as a hash", async () => {
    // The email route draws on the auxiliary allowance, not the sign-in one.
    const { controller, store } = makeEmailController({
      budget: { OTP_MAX_AUX_REQUESTS_PER_NUMBER: 1 },
    });
    const source = '203.0.113.7';

    const first = await controller.requestEmailOtp(
      claims,
      { email: 'new@example.com' } as never,
      source,
    );
    expect(first.dev_code).toHaveLength(6);
    expect(store.rows).toHaveLength(1);
    // The source is what the per-source ceiling counts, and only its hash is kept.
    expect(String(store.rows[0].requestIpHash)).toMatch(/^[0-9a-f]{64}$/);
    expect(String(store.rows[0].requestIpHash)).not.toContain(source);

    // A second address is a different cooldown scope, so only the number's own
    // allowance can refuse this.
    const refused = (await controller
      .requestEmailOtp(claims, { email: 'second@example.com' } as never, source)
      .catch((caught: unknown) => caught)) as HttpException;

    expect(refused.getStatus()).toBe(429);
    expect((refused.getResponse() as { message: string }).message).toMatch(/this number/i);
    // Refused before anything was minted, so no code exists to deliver or leak.
    expect(store.rows).toHaveLength(1);
  });

  it('counts the source across accounts, not only the number', async () => {
    const { controller, store, findUnique } = makeEmailController({
      budget: { OTP_MAX_REQUESTS_PER_SOURCE: 1 },
    });
    const source = '198.51.100.9';

    await controller.requestEmailOtp(claims, { email: 'new@example.com' } as never, source);
    findUnique.mockResolvedValueOnce({ id: 'user_2', mobile: '9876500001', email: null });

    // Another account, another number, same host: the ceiling is on the host.
    const refused = (await controller
      .requestEmailOtp({ sub: 'user_2' } as never, { email: 'third@example.com' } as never, source)
      .catch((caught: unknown) => caught)) as HttpException;

    expect(refused.getStatus()).toBe(429);
    expect((refused.getResponse() as { message: string }).message).toMatch(/network/i);
    expect(store.rows).toHaveLength(1);
  });

  it('cannot spend the allowance the number needs to sign in', async () => {
    const { controller, store } = makeEmailController({
      budget: { OTP_MAX_AUX_REQUESTS_PER_NUMBER: 1 },
    });
    const source = '203.0.113.7';

    await controller.requestEmailOtp(claims, { email: 'new@example.com' } as never, source);
    const refused = (await controller
      .requestEmailOtp(claims, { email: 'second@example.com' } as never, source)
      .catch((caught: unknown) => caught)) as HttpException;

    expect(refused.getStatus()).toBe(429);
    expect(store.rows).toHaveLength(1);

    // The email-change allowance is spent and the sign-in allowance is not — the
    // split exists so that churn here cannot cost the member their login.
    const signIn = await controller.requestOtp(
      { mobile: ACCOUNT.mobile, purpose: 'LOGIN' } as never,
      source,
    );

    expect(signIn.dev_code).toHaveLength(6);
    expect(store.rows.map((row) => row.purpose)).toEqual(['CHANGE_EMAIL', 'LOGIN']);
  });

  /**
   * What a 503 leaves behind.
   *
   * The response tells the member to try again shortly, so the row minted before
   * the send must not then refuse that retry — the same trap the SMS and admin
   * routes were cured of. The store is real here because the cooldown is a
   * property of the row, and a mocked `assertNotCoolingDown` would always let the
   * second call through.
   */
  describe('after a failed send', () => {
    const originalNodeEnv = process.env.NODE_ENV;

    afterEach(() => {
      process.env.NODE_ENV = originalNodeEnv;
    });

    it('accepts the immediate retry, with the undelivered code retired', async () => {
      process.env.NODE_ENV = 'production';
      const { controller, sendOtp, store, otp } = makeEmailController({ emailConfigured: true });
      sendOtp.mockRejectedValueOnce(new Error('MSG91 email rejected the send (HTTP 400)'));

      await expect(
        controller.requestEmailOtp(claims, { email: 'new@example.com' } as never, '203.0.113.7'),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);

      // The row survives as evidence, but nothing can answer to it and its
      // cooldown no longer holds the retry.
      expect(store.rows).toHaveLength(1);
      expect(store.rows[0].status).toBe(OtpStatus.EXPIRED);
      expect(
        await otp.remainingResendSeconds(ACCOUNT.mobile, 'CHANGE_EMAIL', 'new@example.com'),
      ).toBe(0);

      const retry = await controller.requestEmailOtp(
        claims,
        { email: 'new@example.com' } as never,
        '203.0.113.7',
      );

      expect(sendOtp).toHaveBeenCalledTimes(2);
      expect(retry.dev_code).toBeUndefined();
      expect(store.rows.filter((row) => row.status === OtpStatus.PENDING)).toHaveLength(1);

      // The email code spends the same allowance as an SMS one, so it has to be
      // counted the same way: an attempt when minted, a send only when accepted.
      expect(store.rows[0]!.sentAt).toBeNull();
      expect(store.rows[1]!.sentAt).toBeInstanceOf(Date);
    });

    it('writes no code at all when email delivery is unconfigured in production', async () => {
      process.env.NODE_ENV = 'production';
      const { controller, sendOtp, store } = makeEmailController({ emailConfigured: false });

      await expect(
        controller.requestEmailOtp(claims, { email: 'new@example.com' } as never, '203.0.113.7'),
      ).rejects.toBeInstanceOf(ServiceUnavailableException);

      // Nothing was minted, so there is no undelivered code to leak and no
      // cooldown for the retry the 503 asks for.
      expect(sendOtp).not.toHaveBeenCalled();
      expect(store.rows).toHaveLength(0);
    });
  });
});
