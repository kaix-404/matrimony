import { HttpException, HttpStatus, Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ClockService, FrozenClock } from '../common/clock/clock.service';
import { PrismaClient, OtpStatus } from '../prisma/prisma-client';
import { OtpService } from './otp.service';
import { createFakeOtpTable } from '../testing/fake-otp-table';
import type { Env } from '../config/env';
import type { OtpPurpose } from '@matrimony/shared';

const env = {
  OTP_HASH_SECRET: 'test-otp-pepper',
  OTP_MAX_ATTEMPTS: 3,
  OTP_RESEND_COOLDOWN_SECONDS: 60,
  OTP_TTL_SECONDS: 300,
  OTP_REQUEST_WINDOW_SECONDS: 3600,
  OTP_MAX_REQUESTS_PER_NUMBER: 10,
  OTP_MAX_AUX_REQUESTS_PER_NUMBER: 5,
  OTP_MAX_REQUESTS_PER_SOURCE: 30,
  NODE_ENV: 'test',
} as Env;

async function makeService(clock: ClockService, overrides: Partial<Env> = {}) {
  // The table reads the same clock the service does, so a row's `createdAt` and
  // the window boundary are comparable.
  const store = createFakeOtpTable({ now: () => clock.now() });

  const moduleRef = await Test.createTestingModule({
    providers: [
      OtpService,
      { provide: 'ENV', useValue: { ...env, ...overrides } },
      { provide: ClockService, useValue: clock },
      {
        provide: PrismaClient,
        useValue: {
          otpRequest: store,
        },
      },
    ],
  }).compile();

  return { service: moduleRef.get(OtpService), store };
}

const MOBILE = '9876543210';

/**
 * The budget keys are a boot requirement: a missing limit compares false against
 * every count, so the caps would be off while the API answered normally.
 */
describe('OTP service construction', () => {
  const build = (overrides: Partial<Env>): OtpService =>
    new OtpService(
      { otpRequest: createFakeOtpTable() } as never,
      new FrozenClock(new Date('2026-03-01T10:00:00Z')),
      { ...env, ...overrides } as Env,
    );

  it('refuses to build when a budget key is missing', () => {
    expect(() => build({ OTP_MAX_REQUESTS_PER_NUMBER: undefined })).toThrow(
      /OTP_MAX_REQUESTS_PER_NUMBER/,
    );
    expect(() => build({ OTP_MAX_AUX_REQUESTS_PER_NUMBER: undefined })).toThrow(
      /OTP_MAX_AUX_REQUESTS_PER_NUMBER/,
    );
    expect(() => build({ OTP_REQUEST_WINDOW_SECONDS: undefined })).toThrow(
      /OTP_REQUEST_WINDOW_SECONDS/,
    );
    expect(() => build({ OTP_MAX_REQUESTS_PER_SOURCE: undefined })).toThrow(
      /OTP_MAX_REQUESTS_PER_SOURCE/,
    );
  });

  it('refuses a budget that would disable the ceiling', () => {
    expect(() => build({ OTP_MAX_REQUESTS_PER_NUMBER: 0 })).toThrow(/positive integer/);
    expect(() => build({ OTP_MAX_REQUESTS_PER_SOURCE: Number.NaN })).toThrow(/positive integer/);
    expect(() => build({ OTP_REQUEST_WINDOW_SECONDS: -1 })).toThrow(/positive integer/);
  });

  it('builds when every limit is set', () => {
    expect(() => build({})).not.toThrow();
  });
});

describe('OTP issuance', () => {
  it('issues a six-digit code', async () => {
    const { service } = await makeService(new ClockService());

    for (let i = 0; i < 50; i += 1) {
      const issued = await service.issue({ mobile: MOBILE, purpose: 'LOGIN' });
      expect(issued.code).toMatch(/^\d{6}$/);
    }
  });

  it('does not repeat itself across many issues', async () => {
    // A generator that returned the same code twice would make the six digits
    // worth far less than they appear to be.
    const { service } = await makeService(new ClockService());
    const codes = new Set<string>();
    for (let i = 0; i < 200; i += 1) {
      codes.add((await service.issue({ mobile: MOBILE, purpose: 'LOGIN' })).code);
    }
    expect(codes.size).toBeGreaterThan(150);
  });

  it('stores only a hash of the code', async () => {
    const { service, store } = await makeService(new ClockService());
    const issued = await service.issue({ mobile: MOBILE, purpose: 'LOGIN' });

    expect(store.rows[0].codeHash).not.toContain(issued.code);
    expect(String(store.rows[0].codeHash)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('sets expiry and cooldown from server time', async () => {
    const clock = new FrozenClock(new Date('2026-03-01T10:00:00Z'));
    const { service } = await makeService(clock);

    const issued = await service.issue({ mobile: MOBILE, purpose: 'LOGIN' });

    expect(issued.expiresAt.getTime() - clock.now().getTime()).toBe(300_000);
    expect(issued.resendAfterAt.getTime() - clock.now().getTime()).toBe(60_000);
  });

  it('supersedes an earlier live request for the same number and purpose', async () => {
    // Otherwise a user who asked for a resend could still have the first code
    // accepted, and neither code would be the one that "just arrived".
    const { service, store } = await makeService(new ClockService());

    const first = await service.issue({ mobile: MOBILE, purpose: 'REGISTRATION' });
    const second = await service.issue({ mobile: MOBILE, purpose: 'REGISTRATION' });

    expect(
      await service.verify({ mobile: MOBILE, purpose: 'REGISTRATION', code: first.code }),
    ).toBeNull();
    expect(
      await service.verify({ mobile: MOBILE, purpose: 'REGISTRATION', code: second.code }),
    ).not.toBeNull();
    expect(store.rows.find((r) => r.id.endsWith('1'))?.status).toBe(OtpStatus.EXPIRED);
  });

  it('does not supersede a request for a different purpose', async () => {
    const { service } = await makeService(new ClockService());

    const registration = await service.issue({ mobile: MOBILE, purpose: 'REGISTRATION' });
    await service.issue({ mobile: MOBILE, purpose: 'LOGIN' });

    expect(
      await service.verify({ mobile: MOBILE, purpose: 'REGISTRATION', code: registration.code }),
    ).not.toBeNull();
  });

  it("does not supersede another number's request", async () => {
    const { service } = await makeService(new ClockService());

    const other = await service.issue({ mobile: '9000000001', purpose: 'LOGIN' });
    await service.issue({ mobile: MOBILE, purpose: 'LOGIN' });

    expect(
      await service.verify({ mobile: '9000000001', purpose: 'LOGIN', code: other.code }),
    ).not.toBeNull();
  });

  it('records the device id for rate-limit auditing', async () => {
    const { service, store } = await makeService(new ClockService());
    await service.issue({ mobile: MOBILE, purpose: 'LOGIN', deviceId: 'device-abc' });
    expect(store.rows[0].requestDeviceId).toBe('device-abc');
  });
});

describe('OTP verification', () => {
  it('accepts the correct code once', async () => {
    const { service } = await makeService(new ClockService());
    const issued = await service.issue({ mobile: MOBILE, purpose: 'LOGIN' });

    const id = await service.verify({ mobile: MOBILE, purpose: 'LOGIN', code: issued.code });

    expect(id).toBe(issued.id);
  });

  it('refuses the same code a second time', async () => {
    const { service } = await makeService(new ClockService());
    const issued = await service.issue({ mobile: MOBILE, purpose: 'LOGIN' });

    await service.verify({ mobile: MOBILE, purpose: 'LOGIN', code: issued.code });

    expect(
      await service.verify({ mobile: MOBILE, purpose: 'LOGIN', code: issued.code }),
    ).toBeNull();
  });

  it('rejects a wrong code without revealing why', async () => {
    const { service } = await makeService(new ClockService());
    await service.issue({ mobile: MOBILE, purpose: 'LOGIN' });

    expect(await service.verify({ mobile: MOBILE, purpose: 'LOGIN', code: '000000' })).toBeNull();
  });

  it('counts each wrong guess', async () => {
    const { service, store } = await makeService(new ClockService());
    await service.issue({ mobile: MOBILE, purpose: 'LOGIN' });

    await service.verify({ mobile: MOBILE, purpose: 'LOGIN', code: '111111' });
    await service.verify({ mobile: MOBILE, purpose: 'LOGIN', code: '222222' });

    expect(store.rows[0].attempts).toBe(2);
  });

  it('does not count a correct guess against the limit', async () => {
    const { service, store } = await makeService(new ClockService());
    const issued = await service.issue({ mobile: MOBILE, purpose: 'LOGIN' });

    await service.verify({ mobile: MOBILE, purpose: 'LOGIN', code: issued.code });

    expect(store.rows[0].attempts).toBe(0);
  });

  it('stops accepting guesses at the attempt ceiling', async () => {
    const { service, store } = await makeService(new ClockService());
    const issued = await service.issue({ mobile: MOBILE, purpose: 'LOGIN' });

    for (let i = 0; i < env.OTP_MAX_ATTEMPTS; i += 1) {
      expect(await service.verify({ mobile: MOBILE, purpose: 'LOGIN', code: '999999' })).toBeNull();
    }

    // The correct code is now worthless: the request is spent.
    expect(
      await service.verify({ mobile: MOBILE, purpose: 'LOGIN', code: issued.code }),
    ).toBeNull();
    expect(store.rows[0].status).toBe(OtpStatus.ATTEMPT_LIMIT_REACHED);
  });

  it('never exceeds the recorded ceiling under repeated guessing', async () => {
    const { service, store } = await makeService(new ClockService());
    await service.issue({ mobile: MOBILE, purpose: 'LOGIN' });

    for (let i = 0; i < 20; i += 1) {
      await service.verify({ mobile: MOBILE, purpose: 'LOGIN', code: '000000' });
    }

    expect(store.rows[0].attempts).toBe(env.OTP_MAX_ATTEMPTS);
  });

  it('marks the request expired at the exact expiry instant', async () => {
    const clock = new FrozenClock(new Date('2026-03-01T10:00:00Z'));
    const { service, store } = await makeService(clock);
    const issued = await service.issue({ mobile: MOBILE, purpose: 'LOGIN' });

    clock.advance(300_000);

    expect(
      await service.verify({ mobile: MOBILE, purpose: 'LOGIN', code: issued.code }),
    ).toBeNull();
    expect(store.rows[0].status).toBe(OtpStatus.EXPIRED);
  });

  it('accepts a code one millisecond before expiry', async () => {
    const clock = new FrozenClock(new Date('2026-03-01T10:00:00Z'));
    const { service } = await makeService(clock);
    const issued = await service.issue({ mobile: MOBILE, purpose: 'LOGIN' });

    clock.advance(299_999);

    expect(
      await service.verify({ mobile: MOBILE, purpose: 'LOGIN', code: issued.code }),
    ).not.toBeNull();
  });

  it('refuses a code issued for a different number', async () => {
    const { service } = await makeService(new ClockService());
    const issued = await service.issue({ mobile: MOBILE, purpose: 'LOGIN' });

    expect(
      await service.verify({ mobile: '9000000009', purpose: 'LOGIN', code: issued.code }),
    ).toBeNull();
  });

  it('refuses a code issued for a different purpose', async () => {
    // This is what stops a code sent to prove a phone number from also
    // authorising account deletion.
    const { service } = await makeService(new ClockService());
    const issued = await service.issue({ mobile: MOBILE, purpose: 'DELETE_ACCOUNT' });

    expect(
      await service.verify({ mobile: MOBILE, purpose: 'LOGIN', code: issued.code }),
    ).toBeNull();
  });

  it('returns null for a number that never requested a code', async () => {
    const { service } = await makeService(new ClockService());
    expect(await service.verify({ mobile: MOBILE, purpose: 'LOGIN', code: '123456' })).toBeNull();
  });
});

describe('OTP single use', () => {
  it('spends a verified code', async () => {
    const { service, store } = await makeService(new ClockService());
    const issued = await service.issue({ mobile: MOBILE, purpose: 'REGISTRATION' });
    await service.verify({ mobile: MOBILE, purpose: 'REGISTRATION', code: issued.code });

    const spent = await service.consumeVerified({ mobile: MOBILE, purpose: 'REGISTRATION' });

    expect(spent).toBe(true);
    expect(store.rows[0].consumedAt).not.toBeNull();
  });

  it('refuses to spend the same code twice', async () => {
    // This is the registration takeover. Registration is idempotent on mobile
    // and issues tokens whether or not the account already existed, so a code
    // that verified months ago and was never invalidated would hand over a
    // session for an account registered long ago.
    const { service } = await makeService(new ClockService());
    const issued = await service.issue({ mobile: MOBILE, purpose: 'REGISTRATION' });
    await service.verify({ mobile: MOBILE, purpose: 'REGISTRATION', code: issued.code });

    expect(await service.consumeVerified({ mobile: MOBILE, purpose: 'REGISTRATION' })).toBe(true);
    expect(await service.consumeVerified({ mobile: MOBILE, purpose: 'REGISTRATION' })).toBe(false);
  });

  it('grants the spend to exactly one of two concurrent callers', async () => {
    // The `consumedAt IS NULL` predicate lives inside the update, so this is a
    // property of the statement rather than of a read taken first.
    const { service } = await makeService(new ClockService());
    const issued = await service.issue({ mobile: MOBILE, purpose: 'REGISTRATION' });
    await service.verify({ mobile: MOBILE, purpose: 'REGISTRATION', code: issued.code });

    const results = await Promise.all([
      service.consumeVerified({ mobile: MOBILE, purpose: 'REGISTRATION' }),
      service.consumeVerified({ mobile: MOBILE, purpose: 'REGISTRATION' }),
    ]);

    expect(results.filter(Boolean)).toHaveLength(1);
  });

  it('refuses an unverified code', async () => {
    const { service } = await makeService(new ClockService());
    await service.issue({ mobile: MOBILE, purpose: 'REGISTRATION' });

    expect(await service.consumeVerified({ mobile: MOBILE, purpose: 'REGISTRATION' })).toBe(false);
  });

  it('refuses once the code has expired, even if nothing else spent it', async () => {
    // Otherwise a code verified at the end of its window would authorise an
    // unrelated action indefinitely, with nothing left to invalidate it.
    const clock = new FrozenClock(new Date('2026-03-01T10:00:00Z'));
    const { service } = await makeService(clock);
    const issued = await service.issue({ mobile: MOBILE, purpose: 'REGISTRATION' });
    await service.verify({ mobile: MOBILE, purpose: 'REGISTRATION', code: issued.code });

    clock.advance(300_001);

    expect(await service.consumeVerified({ mobile: MOBILE, purpose: 'REGISTRATION' })).toBe(false);
  });

  it('does not spend a code issued for another number or purpose', async () => {
    const { service } = await makeService(new ClockService());
    const login = await service.issue({ mobile: MOBILE, purpose: 'LOGIN' });
    await service.verify({ mobile: MOBILE, purpose: 'LOGIN', code: login.code });

    expect(await service.consumeVerified({ mobile: '9000000009', purpose: 'LOGIN' })).toBe(false);
    expect(await service.consumeVerified({ mobile: MOBILE, purpose: 'REGISTRATION' })).toBe(false);
  });

  it('leaves the status as verified so the audit trail survives', async () => {
    // `consumedAt` is the usability flag; `status` records what happened.
    const { service, store } = await makeService(new ClockService());
    const issued = await service.issue({ mobile: MOBILE, purpose: 'REGISTRATION' });
    await service.verify({ mobile: MOBILE, purpose: 'REGISTRATION', code: issued.code });

    await service.consumeVerified({ mobile: MOBILE, purpose: 'REGISTRATION' });

    expect(store.rows[0].status).toBe(OtpStatus.VERIFIED);
  });

  it('burns every outstanding verified code for the number in one step', async () => {
    // Verifying a second code leaves the first VERIFIED rather than superseding
    // it, so there can be more than one live credential for a number. Spending
    // them all together is deliberate: the step has been satisfied once, and
    // leaving the older row claimable would be a second way to replay it.
    const clock = new FrozenClock(new Date('2026-03-01T10:00:00Z'));
    const { service, store } = await makeService(clock);
    const first = await service.issue({ mobile: MOBILE, purpose: 'LOGIN' });
    await service.verify({ mobile: MOBILE, purpose: 'LOGIN', code: first.code });

    clock.advance(1000);
    const second = await service.issue({ mobile: MOBILE, purpose: 'LOGIN' });
    await service.verify({ mobile: MOBILE, purpose: 'LOGIN', code: second.code });

    expect(await service.consumeVerified({ mobile: MOBILE, purpose: 'LOGIN' })).toBe(true);
    expect(store.rows.every((r) => r.consumedAt !== null)).toBe(true);
    expect(await service.consumeVerified({ mobile: MOBILE, purpose: 'LOGIN' })).toBe(false);
  });

  it('does not spend a code belonging to a different number or purpose', async () => {
    // The predicate is part of the claim, so another number's live code cannot
    // be retired by this one and, more importantly, cannot be spent by it.
    const clock = new FrozenClock(new Date('2026-03-01T10:00:00Z'));
    const { service, store } = await makeService(clock);
    const mine = await service.issue({ mobile: MOBILE, purpose: 'LOGIN' });
    await service.verify({ mobile: MOBILE, purpose: 'LOGIN', code: mine.code });

    const other = await service.issue({ mobile: '9000000009', purpose: 'LOGIN' });
    await service.verify({ mobile: '9000000009', purpose: 'LOGIN', code: other.code });

    await service.consumeVerified({ mobile: MOBILE, purpose: 'LOGIN' });

    const otherRow = store.rows.find((r) => r.id === other.id);
    expect(otherRow?.consumedAt).toBeNull();
  });
});

describe('OTP cooldown', () => {
  it('reports the remaining wait', async () => {
    const clock = new FrozenClock(new Date('2026-03-01T10:00:00Z'));
    const { service } = await makeService(clock);

    await service.issue({ mobile: MOBILE, purpose: 'LOGIN' });

    expect(await service.remainingResendSeconds(MOBILE, 'LOGIN')).toBe(60);

    clock.advance(30_000);
    expect(await service.remainingResendSeconds(MOBILE, 'LOGIN')).toBe(30);

    clock.advance(30_000);
    expect(await service.remainingResendSeconds(MOBILE, 'LOGIN')).toBe(0);
  });

  it('throws 429 while cooling down, with the wait in the body', async () => {
    const { service } = await makeService(new FrozenClock(new Date('2026-03-01T10:00:00Z')));
    await service.issue({ mobile: MOBILE, purpose: 'LOGIN' });

    await expect(service.assertNotCoolingDown(MOBILE, 'LOGIN')).rejects.toMatchObject({
      status: HttpStatus.TOO_MANY_REQUESTS,
      response: { retry_after_seconds: 60 },
    });
  });

  it('allows a request once the cooldown has passed', async () => {
    const clock = new FrozenClock(new Date('2026-03-01T10:00:00Z'));
    const { service } = await makeService(clock);

    await service.issue({ mobile: MOBILE, purpose: 'LOGIN' });
    clock.advance(60_000);

    await expect(service.assertNotCoolingDown(MOBILE, 'LOGIN')).resolves.toBeUndefined();
  });

  it('does not count a cooldown against another number', async () => {
    const { service } = await makeService(new FrozenClock(new Date('2026-03-01T10:00:00Z')));
    await service.issue({ mobile: MOBILE, purpose: 'LOGIN' });

    await expect(service.assertNotCoolingDown('9000000002', 'LOGIN')).resolves.toBeUndefined();
  });

  it('does not count a cooldown against another purpose', async () => {
    const { service } = await makeService(new FrozenClock(new Date('2026-03-01T10:00:00Z')));
    await service.issue({ mobile: MOBILE, purpose: 'LOGIN' });

    await expect(service.assertNotCoolingDown(MOBILE, 'DELETE_ACCOUNT')).resolves.toBeUndefined();
  });

  it('lets the member retry at once after a code that was never delivered', async () => {
    // The controller mints the code before the send, so a rejected send used to
    // leave a live PENDING row behind: the member was told "try again shortly",
    // retried, and was refused by the cooldown held by a message that never
    // arrived. Discarding the row has to release both the code and the wait.
    const clock = new FrozenClock(new Date('2026-03-01T10:00:00Z'));
    const { service, store } = await makeService(clock);

    const issued = await service.issue({ mobile: MOBILE, purpose: 'LOGIN' });
    await service.discardUndelivered(issued.id);

    expect(store.rows[0].status).toBe(OtpStatus.EXPIRED);
    expect(await service.remainingResendSeconds(MOBILE, 'LOGIN')).toBe(0);
    await expect(service.assertNotCoolingDown(MOBILE, 'LOGIN')).resolves.toBeUndefined();
    // And the code nobody received cannot be spent by whoever guessed it.
    expect(
      await service.verify({ mobile: MOBILE, purpose: 'LOGIN', code: issued.code }),
    ).toBeNull();
  });

  it('keeps the wait for a code that hit its attempt ceiling', async () => {
    // Only an undelivered code releases the cooldown. A number that worked
    // through its guesses is refused for another reason entirely, and letting it
    // order a fresh SMS at once would make guessing a way to spend the budget.
    // Spending the ceiling happens on the attempt after it, so the row is still
    // PENDING while the last guess is counted.
    const clock = new FrozenClock(new Date('2026-03-01T10:00:00Z'));
    const { service, store } = await makeService(clock);

    await service.issue({ mobile: MOBILE, purpose: 'LOGIN' });
    for (let i = 0; i < env.OTP_MAX_ATTEMPTS; i += 1) {
      await service.verify({ mobile: MOBILE, purpose: 'LOGIN', code: '999999' });
    }
    expect(store.rows[0].status).toBe(OtpStatus.PENDING);

    await service.verify({ mobile: MOBILE, purpose: 'LOGIN', code: '999999' });

    expect(store.rows[0].status).toBe(OtpStatus.ATTEMPT_LIMIT_REACHED);
    expect(await service.remainingResendSeconds(MOBILE, 'LOGIN')).toBe(60);
  });

  it('leaves a live code for another purpose alone when one is discarded', async () => {
    const clock = new FrozenClock(new Date('2026-03-01T10:00:00Z'));
    const { service } = await makeService(clock);

    const login = await service.issue({ mobile: MOBILE, purpose: 'LOGIN' });
    const deletion = await service.issue({ mobile: MOBILE, purpose: 'DELETE_ACCOUNT' });

    await service.discardUndelivered(login.id);

    expect(await service.remainingResendSeconds(MOBILE, 'DELETE_ACCOUNT')).toBe(60);
    expect(
      await service.verify({ mobile: MOBILE, purpose: 'DELETE_ACCOUNT', code: deletion.code }),
    ).not.toBeNull();
  });
});

/**
 * The SMS budget.
 *
 * The cooldown alone does not bound cost. It is cleared when a send fails, which
 * is required for the retry a 503 asks for and is exactly what makes an outage
 * expensive: every tap while the provider is down is another send once it comes
 * back. Counting rows inside a window stops that, and counting rows rather than
 * reading a counter out of memory is what survives a restart.
 */
describe('OTP request budget', () => {
  const BUDGET = {
    OTP_REQUEST_WINDOW_SECONDS: 3600,
    OTP_MAX_REQUESTS_PER_NUMBER: 3,
    OTP_MAX_AUX_REQUESTS_PER_NUMBER: 2,
    OTP_MAX_REQUESTS_PER_SOURCE: 4,
  } as Partial<Env>;
  const IP = '203.0.113.7';

  /** One code per 61 seconds, so the cooldown never answers for the budget. */
  async function spend(
    service: OtpService,
    clock: FrozenClock,
    times: number,
    mobile = MOBILE,
    ip: string | null = IP,
    purpose: OtpPurpose = 'LOGIN',
  ): Promise<void> {
    for (let i = 0; i < times; i += 1) {
      await service.assertWithinRequestBudget({ mobile, purpose, ip });
      await service.issue({ mobile, purpose, ip });
      clock.advance(61_000);
    }
  }

  it('refuses the next code once the number has asked for its allowance', async () => {
    const clock = new FrozenClock(new Date('2026-03-01T10:00:00Z'));
    const { service } = await makeService(clock, BUDGET);

    await spend(service, clock, 3);

    // Three rows, each a minute apart, so nothing is cooling down: only the
    // ceiling can refuse this.
    const error = (await service
      .assertWithinRequestBudget({ mobile: MOBILE, purpose: 'LOGIN', ip: IP })
      .catch((caught: unknown) => caught)) as HttpException;
    const body = error.getResponse() as { message: string; retry_after_seconds: number };

    expect(error.getStatus()).toBe(HttpStatus.TOO_MANY_REQUESTS);
    expect(body.message).toMatch(/this number/i);
    // The first row leaves the window 3600s after it was written, which is what
    // the caller is told to wait for — not an unknown delay.
    expect(body.retry_after_seconds).toBe(3600 - 183);
  });

  it('reopens the allowance as the oldest code leaves the window', async () => {
    const clock = new FrozenClock(new Date('2026-03-01T10:00:00Z'));
    const { service } = await makeService(clock, BUDGET);

    await spend(service, clock, 3);
    clock.advance(3_600_000 - 183_000);

    await expect(
      service.assertWithinRequestBudget({ mobile: MOBILE, purpose: 'LOGIN', ip: IP }),
    ).resolves.toBeUndefined();
  });

  it('caps how many numbers one source may ask for, whatever the numbers are', async () => {
    const clock = new FrozenClock(new Date('2026-03-01T10:00:00Z'));
    const { service, store } = await makeService(clock, BUDGET);
    const source = '198.51.100.9';

    for (let i = 0; i < 4; i += 1) {
      const mobile = `98765432${i}0`;
      await service.assertWithinRequestBudget({ mobile, purpose: 'LOGIN', ip: source });
      await service.issue({ mobile, purpose: 'LOGIN', ip: source });
    }

    // A number nobody has texted is still refused: the source has spent its
    // allowance across the others.
    const error = (await service
      .assertWithinRequestBudget({ mobile: '9000000001', purpose: 'LOGIN', ip: source })
      .catch((caught: unknown) => caught)) as HttpException;
    expect(error.getStatus()).toBe(HttpStatus.TOO_MANY_REQUESTS);
    expect((error.getResponse() as { message: string }).message).toMatch(/network/i);

    // Another host is unrelated to it.
    await expect(
      service.assertWithinRequestBudget({
        mobile: '9000000001',
        purpose: 'LOGIN',
        ip: '198.51.100.10',
      }),
    ).resolves.toBeUndefined();

    // The address itself is never written: only a hash of it, so the table cannot
    // be read back as a list of hosts that tried to sign in.
    expect(String(store.rows[0].requestIpHash)).toMatch(/^[0-9a-f]{64}$/);
    expect(String(store.rows[0].requestIpHash)).not.toContain(source);
  });

  it('keeps a failed send in the budget, so an outage cannot refill it', async () => {
    const clock = new FrozenClock(new Date('2026-03-01T10:00:00Z'));
    const { service, store } = await makeService(clock, BUDGET);

    // Exactly what the controller does on a 503: the code is retired and its
    // cooldown released, and the slot is still spent.
    for (let i = 0; i < 3; i += 1) {
      await service.assertWithinRequestBudget({ mobile: MOBILE, purpose: 'LOGIN', ip: IP });
      const issued = await service.issue({ mobile: MOBILE, purpose: 'LOGIN', ip: IP });
      await service.discardUndelivered(issued.id);
      clock.advance(61_000);
    }

    expect(store.rows.map((row) => row.status)).toEqual([
      OtpStatus.EXPIRED,
      OtpStatus.EXPIRED,
      OtpStatus.EXPIRED,
    ]);
    // Every wait was released and the retries were allowed through; that is the
    // path that had no ceiling.
    await expect(service.assertNotCoolingDown(MOBILE, 'LOGIN')).resolves.toBeUndefined();

    const error = (await service
      .assertWithinRequestBudget({ mobile: MOBILE, purpose: 'LOGIN', ip: IP })
      .catch((caught: unknown) => caught)) as HttpException;
    expect(error.getStatus()).toBe(HttpStatus.TOO_MANY_REQUESTS);
  });

  it('still caps the number when the request arrives without a source address', async () => {
    const clock = new FrozenClock(new Date('2026-03-01T10:00:00Z'));
    const { service } = await makeService(clock, BUDGET);

    await spend(service, clock, 3, MOBILE, null);

    // No address to count means no source ceiling, but the number is still the
    // thing being texted, so its allowance applies on its own.
    const error = (await service
      .assertWithinRequestBudget({ mobile: MOBILE, purpose: 'LOGIN', ip: null })
      .catch((caught: unknown) => caught)) as HttpException;
    expect(error.getStatus()).toBe(HttpStatus.TOO_MANY_REQUESTS);
    expect((error.getResponse() as { message: string }).message).toMatch(/this number/i);
  });

  /**
   * Why the number has two allowances.
   *
   * `POST /auth/otp/request` accepts CHANGE_MOBILE for any number without an
   * account and without a delivered code: the send itself is what spends the
   * slot. Pooled with LOGIN, that made "text this stranger ten times" a way to
   * lock the owner out of signing in for the hour. The auxiliary allowance is
   * spent first, and the door stays open.
   */
  it('keeps the sign-in allowance free while auxiliary purposes spend their own', async () => {
    const clock = new FrozenClock(new Date('2026-03-01T10:00:00Z'));
    const { service } = await makeService(clock, BUDGET);

    await spend(service, clock, 2, MOBILE, IP, 'CHANGE_MOBILE');

    // The auxiliary allowance (2) is gone...
    const error = (await service
      .assertWithinRequestBudget({ mobile: MOBILE, purpose: 'CHANGE_MOBILE', ip: IP })
      .catch((caught: unknown) => caught)) as HttpException;
    expect(error.getStatus()).toBe(HttpStatus.TOO_MANY_REQUESTS);
    expect((error.getResponse() as { message: string }).message).toMatch(/this number/i);

    // ...and the sign-in allowance (3) has not been touched by any of it, so the
    // member can still get into their own account.
    await expect(
      service.assertWithinRequestBudget({ mobile: MOBILE, purpose: 'LOGIN', ip: IP }),
    ).resolves.toBeUndefined();
    await expect(
      service.assertWithinRequestBudget({ mobile: MOBILE, purpose: 'REGISTRATION', ip: IP }),
    ).resolves.toBeUndefined();
  });

  it('leaves the auxiliary allowance alone when sign-in codes are what is spent', async () => {
    const clock = new FrozenClock(new Date('2026-03-01T10:00:00Z'));
    const { service } = await makeService(clock, BUDGET);

    // REGISTRATION shares the sign-in allowance with LOGIN, because both end in a
    // session and the app moves between them inside one flow.
    await spend(service, clock, 3);

    const error = (await service
      .assertWithinRequestBudget({ mobile: MOBILE, purpose: 'REGISTRATION', ip: IP })
      .catch((caught: unknown) => caught)) as HttpException;
    expect(error.getStatus()).toBe(HttpStatus.TOO_MANY_REQUESTS);

    // A number change is still allowed: signing in is the path that must not be
    // starved, not the only path that may send anything.
    await expect(
      service.assertWithinRequestBudget({ mobile: MOBILE, purpose: 'CHANGE_MOBILE', ip: IP }),
    ).resolves.toBeUndefined();
  });

  /**
   * What an operator can see when the caps refuse traffic.
   *
   * The 429 body deliberately does not say which ceiling was hit, so the log line
   * is the only place the difference between a number at its cap and a host
   * spending everyone's allowance exists. It also has to be parseable: a wave is
   * counted by reading these lines, not by grepping prose.
   */
  describe('refusal telemetry', () => {
    afterEach(() => {
      jest.restoreAllMocks();
    });

    /** The structured payload of the first refusal line logged since the spy. */
    function refusalPayload(warn: jest.SpyInstance): Record<string, unknown> {
      const prefix = '[otp-budget] ';
      const line = warn.mock.calls
        .map(([message]) => String(message))
        .find((message) => message.startsWith(prefix));
      expect(line).toBeDefined();
      return JSON.parse(String(line).slice(prefix.length)) as Record<string, unknown>;
    }

    it('logs which allowance refused the request, with the cap it met', async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const clock = new FrozenClock(new Date('2026-03-01T10:00:00Z'));
      const { service } = await makeService(clock, BUDGET);

      await spend(service, clock, 3);
      await expect(
        service.assertWithinRequestBudget({ mobile: MOBILE, purpose: 'LOGIN', ip: IP }),
      ).rejects.toBeInstanceOf(HttpException);

      expect(refusalPayload(warn)).toMatchObject({
        event: 'otp_budget_refused',
        allowance: 'number',
        purpose: 'LOGIN',
        // The sign-in class is named because starving it is what locks a member
        // out, while starving the auxiliary class costs an hour of convenience.
        purpose_class: 'sign_in',
        spent: 3,
        cap: 3,
        window_seconds: 3600,
        // The oldest row leaves the window in 57 minutes, which is the number a
        // tuner needs next to the refusal.
        retry_after_seconds: 3600 - 183,
      });
    });

    it('keeps the number and the address out of the line', async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const clock = new FrozenClock(new Date('2026-03-01T10:00:00Z'));
      const { service } = await makeService(clock, BUDGET);

      await spend(service, clock, 3);
      await service
        .assertWithinRequestBudget({ mobile: MOBILE, purpose: 'LOGIN', ip: IP })
        .catch(() => undefined);

      const payload = refusalPayload(warn);
      // Only truncated peppered hashes: enough to group repeated attempts for
      // support, useless as a directory of members' phone numbers or hosts.
      expect(JSON.stringify(payload)).not.toContain(MOBILE);
      expect(JSON.stringify(payload)).not.toContain(IP);
      expect(String(payload.mobile_ref)).toMatch(/^[0-9a-f]{12}$/);
      expect(String(payload.source_ref)).toMatch(/^[0-9a-f]{12}$/);
    });

    it('names the source allowance when that is the one that ran out', async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const clock = new FrozenClock(new Date('2026-03-01T10:00:00Z'));
      const { service } = await makeService(clock, BUDGET);
      const source = '198.51.100.9';

      for (let i = 0; i < 4; i += 1) {
        await service.assertWithinRequestBudget({
          mobile: `98765432${i}0`,
          purpose: 'LOGIN',
          ip: source,
        });
        await service.issue({ mobile: `98765432${i}0`, purpose: 'LOGIN', ip: source });
      }
      await service
        .assertWithinRequestBudget({ mobile: '9000000001', purpose: 'LOGIN', ip: source })
        .catch(() => undefined);

      // A host spending many numbers' worth of allowance reads differently from a
      // number at its own cap, which is the whole reason for the line.
      expect(refusalPayload(warn)).toMatchObject({
        allowance: 'source',
        purpose: 'LOGIN',
        spent: 4,
        cap: BUDGET.OTP_MAX_REQUESTS_PER_SOURCE,
        mobile_ref: expect.any(String),
      });
    });

    it('writes nothing when the request fits its allowance', async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const clock = new FrozenClock(new Date('2026-03-01T10:00:00Z'));
      const { service } = await makeService(clock, BUDGET);

      await spend(service, clock, 2);

      // A line for every allowed request would bury the refusals it exists to
      // count.
      expect(warn).not.toHaveBeenCalled();
    });
  });
});

/**
 * Delivery bookkeeping, which is what makes "codes asked for" and "messages paid
 * for" different numbers.
 *
 * The budget counts rows, so a send that never happened still spends a slot. The
 * count of accepted sends is the other half: it says what that spending bought,
 * and it is read per day by `/health/ready`.
 */
describe('OTP delivery bookkeeping', () => {
  it('records when a provider accepted the code', async () => {
    const clock = new FrozenClock(new Date('2026-03-01T10:00:00Z'));
    const { service, store } = await makeService(clock);

    const issued = await service.issue({ mobile: MOBILE, purpose: 'LOGIN' });
    // Minting alone is an attempt, not a send: the echo path and an outage never
    // reach here, and counting them as delivered would make the caps untunable.
    expect(store.rows[0]!.sentAt).toBeNull();

    clock.advance(5_000);
    await service.markSent(issued.id);

    expect(store.rows[0]!.sentAt).toEqual(clock.now());
  });

  it('keeps the first timestamp when the same code is marked twice', async () => {
    const clock = new FrozenClock(new Date('2026-03-01T10:00:00Z'));
    const { service, store } = await makeService(clock);
    const issued = await service.issue({ mobile: MOBILE, purpose: 'LOGIN' });

    await service.markSent(issued.id);
    clock.advance(30_000);
    await service.markSent(issued.id);

    // The day a code was sent is a fact about the send, so a repeated bookkeeping
    // call must not drag it across a midnight boundary.
    expect(store.rows[0]!.sentAt).toEqual(new Date('2026-03-01T10:00:00Z'));
  });

  it('does not turn a delivered code into an error when the count cannot be written', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const clock = new FrozenClock(new Date('2026-03-01T10:00:00Z'));
    const service = new OtpService(
      {
        otpRequest: {
          updateMany: jest.fn().mockRejectedValue(new Error('connection reset')),
        },
      } as never,
      clock,
      env,
    );

    // The member's message has already left. Failing their request now would
    // report a delivery failure that did not happen.
    await expect(service.markSent('otp_1')).resolves.toBeUndefined();
    expect(String(warn.mock.calls[0]?.[0])).toMatch(/could not record a delivered code/);

    warn.mockRestore();
  });
});

/**
 * The store-review code (docs/plan/reviewer-access.md).
 *
 * A fixed code is a substitute for one SMS, not a second way into an account. It
 * answers a live, unexpired request for an allowlisted number; it fails exactly
 * as a wrong SMS code does, spending an attempt; and it is off unless the
 * deployment set both the allowlist and the code. Each of those is a separate
 * failure, so each is pinned separately here.
 */
describe('OTP store-review code', () => {
  const reviewer = '9000000099';
  const reviewEnv = {
    REVIEW_ACCOUNT_MOBILES: [reviewer],
    REVIEW_ACCOUNT_CODE: 'review-code-123',
    REVIEW_ACCOUNT_BANDS: [],
  };

  it('accepts the configured code for an allowlisted number and consumes the row', async () => {
    const { service, store } = await makeService(new ClockService(), reviewEnv);
    await service.issue({ mobile: reviewer, purpose: 'LOGIN' });

    const verified = await service.verify({
      mobile: reviewer,
      purpose: 'LOGIN',
      code: 'review-code-123',
    });

    expect(typeof verified).toBe('string');
    expect(store.rows[0].status).toBe(OtpStatus.VERIFIED);
  });

  it('answers a wrong review code exactly like a wrong SMS code', async () => {
    const { service, store } = await makeService(new ClockService(), reviewEnv);
    await service.issue({ mobile: reviewer, purpose: 'LOGIN' });

    const verified = await service.verify({ mobile: reviewer, purpose: 'LOGIN', code: 'nope' });

    expect(verified).toBeNull();
    expect(store.rows[0].status).toBe(OtpStatus.PENDING);
    // Counted, so the fixed code is no cheaper to guess than six random digits.
    expect(store.rows[0].attempts).toBe(1);
  });

  it('refuses the configured code for a number that is not on the allowlist', async () => {
    const { service, store } = await makeService(new ClockService(), reviewEnv);
    await service.issue({ mobile: MOBILE, purpose: 'LOGIN' });

    const verified = await service.verify({
      mobile: MOBILE,
      purpose: 'LOGIN',
      code: 'review-code-123',
    });

    expect(verified).toBeNull();
    expect(store.rows[0].attempts).toBe(1);
  });

  it('stays shut when no code is configured, even for an allowlisted number', async () => {
    const { service, store } = await makeService(new ClockService(), {
      REVIEW_ACCOUNT_MOBILES: [reviewer],
      REVIEW_ACCOUNT_CODE: '',
    });
    await service.issue({ mobile: reviewer, purpose: 'LOGIN' });

    const verified = await service.verify({ mobile: reviewer, purpose: 'LOGIN', code: '' });

    expect(verified).toBeNull();
    expect(store.rows[0].attempts).toBe(1);
  });

  it('leaves the ordinary SMS code working for an allowlisted number', async () => {
    const { service } = await makeService(new ClockService(), reviewEnv);
    const issued = await service.issue({ mobile: reviewer, purpose: 'LOGIN' });

    const verified = await service.verify({
      mobile: reviewer,
      purpose: 'LOGIN',
      code: issued.code,
    });

    expect(typeof verified).toBe('string');
  });
});
