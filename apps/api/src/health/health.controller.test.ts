import { Test } from '@nestjs/testing';
import { RequestMethod, ServiceUnavailableException } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { PrismaService } from '../prisma/prisma.module';
import { ClockDriftGuard, ClockService } from '../common/clock/clock.service';
import { VerificationGateway } from '../verification/verification.gateway';
import { SmsGateway } from '../sms/sms.gateway';
import { EmailGateway } from '../email/email.gateway';
import { PushGateway } from '../push/push.gateway';
import { PaymentGateway } from '../payments/payment.gateway';
import { HealthController } from './health.controller';
import { HealthService } from './health.service';
import { OtpBudgetStatusService, type OtpBudgetDay } from './otp-budget-status.service';
import { FeatureFlagsService } from '../common/features/feature-flags.service';
import {
  ReconciliationStatusService,
  type ReconciliationStatus,
} from '../reconciliation/reconciliation-status.service';
import { PushBacklogService, type PushBacklog } from '../notifications/push-backlog.service';
import {
  AccountRetentionStatusService,
  type AccountRetentionReport,
} from '../moderation/account-retention-status.service';
import type { Env } from '../config/env';

/**
 * Readiness has to answer two different questions without confusing them: is this
 * instance able to serve traffic, and which integrations are still switched off.
 *
 * That distinction is what these tests are about. A deployment waiting on the
 * client's MSG91 or Firebase keys is fully functional — registration, discovery
 * and payments all work — so an unconfigured provider must not take the instance
 * out of the load balancer and turn a missing key into an outage.
 */
async function build(
  options: {
    database?: boolean;
    clock?: boolean;
    sms?: boolean;
    email?: boolean;
    emailTemplate?: boolean;
    push?: boolean;
    identity?: boolean;
    twoFactorSigning?: 'off' | 'parsed' | 'unusable';
    payments?: boolean;
    paymentWebhooks?: boolean;
    billingProvider?: 'RAZORPAY' | 'PLAY' | 'NONE';
    billingDisabledReason?: string;
    reconciliation?: Partial<ReconciliationStatus>;
    pushBacklog?: Partial<PushBacklog> | null;
    accountRetention?: Partial<AccountRetentionReport> | null;
    otpBudget?: Partial<OtpBudgetDay> | null;
    clockCheckedAtMs?: number | null;
    recommendations?: number;
  } = {},
) {
  const moduleRef = await Test.createTestingModule({
    controllers: [HealthController],
    providers: [
      HealthService,
      { provide: PrismaService, useValue: { isHealthy: async () => options.database ?? true } },
      {
        provide: ClockService,
        useValue: { now: (): Date => new Date('2026-11-11T12:00:00.000Z') },
      },
      {
        provide: ClockDriftGuard,
        useValue: {
          isHealthy: () => options.clock ?? true,
          observedDriftMs: () => null,
          // Fresh relative to the frozen clock below, so the basic report is a
          // guard that is still checking.
          lastCheckedAtMs: () =>
            options.clockCheckedAtMs === undefined
              ? new Date('2026-11-11T11:59:30.000Z').getTime()
              : options.clockCheckedAtMs,
        },
      },
      {
        provide: VerificationGateway,
        useValue: {
          configured: options.identity ?? false,
          twoFactorSigning: options.twoFactorSigning ?? 'off',
        },
      },
      { provide: SmsGateway, useValue: { configured: options.sms ?? false } },
      {
        provide: EmailGateway,
        useValue: {
          configured: options.email ?? false,
          templateConfigured: options.emailTemplate ?? false,
        },
      },
      { provide: PushGateway, useValue: { configured: options.push ?? false } },
      {
        provide: PaymentGateway,
        useValue: {
          configured: options.payments ?? false,
          webhookConfigured: options.paymentWebhooks ?? false,
          provider: options.billingProvider ?? 'RAZORPAY',
          disabledReason: options.billingDisabledReason ?? null,
        },
      },
      {
        provide: ReconciliationStatusService,
        useValue: {
          snapshot: (): ReconciliationStatus => ({
            runs: 1,
            inFlight: false,
            startedAt: '2026-11-11T11:59:00.000Z',
            lastRun: null,
            consecutiveFailures: 0,
            lastError: null,
            stale: false,
            ...options.reconciliation,
          }),
        },
      },
      {
        provide: PushBacklogService,
        useValue: {
          measure: async (): Promise<PushBacklog | null> =>
            options.pushBacklog === null
              ? null
              : {
                  due: 0,
                  abandoned: 0,
                  oldestAt: null,
                  oldestAgeSeconds: null,
                  overdue: false,
                  ...options.pushBacklog,
                },
        },
      },
      {
        provide: AccountRetentionStatusService,
        useValue: {
          measure: async (): Promise<AccountRetentionReport | null> =>
            options.accountRetention === null
              ? null
              : {
                  due: 0,
                  undated: 0,
                  oldestDueAt: null,
                  oldestOverdueSeconds: null,
                  overdue: false,
                  ...options.accountRetention,
                },
        },
      },
      {
        provide: OtpBudgetStatusService,
        useValue: {
          measure: async (): Promise<OtpBudgetDay | null> =>
            options.otpBudget === null
              ? null
              : { day: '2026-11-11', attempts: 0, sends: 0, undelivered: 0, ...options.otpBudget },
        },
      },
      {
        provide: FeatureFlagsService,
        useValue: new FeatureFlagsService({
          FEATURE_AI_RECOMMENDATIONS: options.recommendations ?? false,
        } as unknown as Env),
      },
    ],
  }).compile();
  return moduleRef;
}

describe('HealthController (section 46 readiness)', () => {
  it('reports each provider as configured or not, alongside the real checks', async () => {
    const controller = await build({ sms: true, identity: true }).then((ref) =>
      ref.get(HealthController),
    );

    const report = await controller.ready();

    expect(report.status).toBe('ok');
    expect(report.checks).toEqual({
      database: 'up',
      clock: 'up',
      clockGuard: 'up',
      identityVerification: 'up',
      identityVerificationSignature: 'off',
      sms: 'up',
      email: 'down',
      emailTemplate: 'down',
      push: 'down',
      payments: 'down',
      paymentWebhooks: 'down',
      reconciliation: 'up',
      pushDispatch: 'up',
      accountRetention: 'up',
    });
  });

  it('reports the 2FA key state apart from the client credentials', async () => {
    const parsed = await build({ identity: true, twoFactorSigning: 'parsed' }).then((ref) =>
      ref.get(HealthController),
    );
    expect((await parsed.ready()).checks.identityVerificationSignature).toBe('up');

    const unusable = await build({ identity: true, twoFactorSigning: 'unusable' }).then((ref) =>
      ref.get(HealthController),
    );
    const report = await unusable.ready();

    // The credentials are present, so the row above stays `up`: reporting
    // identity verification as down would send an operator to look for a client
    // id that is already in the container.
    expect(report.checks.identityVerification).toBe('up');
    expect(report.checks.identityVerificationSignature).toBe('down');
    // Informational, like every provider check: a key that does not parse
    // must not take a working API out of rotation.
    expect(report.status).toBe('ok');
  });

  it('reports no signature as off rather than down, since the whitelist works', async () => {
    const controller = await build({ identity: true }).then((ref) => ref.get(HealthController));

    expect((await controller.ready()).checks.identityVerificationSignature).toBe('off');
  });

  it('reports the last sweep, so a sweeper that never ran is visible', async () => {
    const controller = await build({ reconciliation: { runs: 0 } }).then((ref) =>
      ref.get(HealthController),
    );

    const report = await controller.ready();

    // Booted milliseconds ago: a sweep that has not finished yet is normal, not
    // a fault. `runs: 0` is what a reader looks at on an instance older than
    // the grace period.
    expect(report.checks.reconciliation).toBe('up');
    expect(report.reconciliation.runs).toBe(0);
  });

  it('marks reconciliation down when sweeps keep failing, without failing readiness', async () => {
    const controller = await build({
      reconciliation: {
        runs: 9,
        consecutiveFailures: 9,
        lastError: 'Cashfree DigiLocker status failed (HTTP 403)',
      },
    }).then((ref) => ref.get(HealthController));

    const report = await controller.ready();

    // The failure this reports is a silent repair path, not an outage: members
    // are served either way, so it must not take the instance out of rotation.
    expect(report.status).toBe('ok');
    expect(report.checks.reconciliation).toBe('down');
    expect(report.reconciliation).toMatchObject({
      runs: 9,
      consecutiveFailures: 9,
      lastError: 'Cashfree DigiLocker status failed (HTTP 403)',
    });
  });

  it('marks reconciliation down when the timer has stopped, without failing readiness', async () => {
    const controller = await build({ reconciliation: { runs: 12, stale: true } }).then((ref) =>
      ref.get(HealthController),
    );

    const report = await controller.ready();

    // Nothing failed and nothing is running: the last sweep was clean, and the
    // timer that should have started the next one died. That is not "Running
    // normally", and it must not take the instance out of rotation either.
    expect(report.status).toBe('ok');
    expect(report.checks.reconciliation).toBe('down');
    expect(report.reconciliation).toMatchObject({ consecutiveFailures: 0, stale: true });
  });

  it('reports when the clock was last checked', async () => {
    const controller = await build().then((ref) => ref.get(HealthController));

    const report = await controller.ready();

    expect(report.clockGuard).toEqual({
      lastCheckedAt: '2026-11-11T11:59:30.000Z',
      observedDriftMs: null,
      stale: false,
    });
    expect(report.checks.clockGuard).toBe('up');
  });

  it('marks the clock guard down when it has not checked recently, without failing readiness', async () => {
    const controller = await build({
      clockCheckedAtMs: new Date('2026-11-11T11:55:00.000Z').getTime(),
    }).then((ref) => ref.get(HealthController));

    const report = await controller.ready();

    // "No jump seen" is the last verdict, five minutes old. That is not the clock
    // jumping, so readiness stays ok; but it is no longer a current answer.
    expect(report.status).toBe('ok');
    expect(report.checks.clock).toBe('up');
    expect(report.checks.clockGuard).toBe('down');
    expect(report.clockGuard).toMatchObject({ stale: true, observedDriftMs: null });
  });

  it('gives a guard that has not checked yet the boot grace', async () => {
    const controller = await build({ clockCheckedAtMs: null }).then((ref) =>
      ref.get(HealthController),
    );

    const report = await controller.ready();

    // Booted milliseconds ago: the first check runs at bootstrap, so this is not
    // yet a stopped watchdog.
    expect(report.clockGuard).toMatchObject({ lastCheckedAt: null, stale: false });
    expect(report.checks.clockGuard).toBe('up');
  });

  it('exposes the alert probe at /health/alerts', () => {
    // The scheduled prober treats a 404 as "not deployed" and stays quiet, so the
    // route has to be pinned here and in CI instead: a regression that removes it
    // would otherwise be silent on both sides.
    expect(Reflect.getMetadata(PATH_METADATA, HealthController)).toBe('health');
    expect(Reflect.getMetadata(PATH_METADATA, HealthController.prototype.alerts)).toBe('alerts');
    expect(Reflect.getMetadata(METHOD_METADATA, HealthController.prototype.alerts)).toBe(
      RequestMethod.GET,
    );
  });

  it('answers the alert probe 200 when only unconfigured providers are down', async () => {
    const controller = await build().then((ref) => ref.get(HealthController));
    const status = jest.fn();

    const alert = await controller.alerts({ status } as never);

    // The default mocks leave email, SMS, push, identity and payments
    // unconfigured, which is a deployment state and must never page anyone.
    expect(alert.status).toBe('ok');
    expect(alert.down).toEqual([]);
    expect(status).toHaveBeenCalledWith(200);
  });

  it('answers 503 and names the stalled repair paths', async () => {
    const controller = await build({
      // Push configured, or the dispatcher is correctly a no-op and the queue is
      // expected to grow: `push` is the check that answers for that deployment.
      push: true,
      accountRetention: { due: 3, oldestOverdueSeconds: 90_000, overdue: true },
      pushBacklog: { due: 4, overdue: true },
    }).then((ref) => ref.get(HealthController));
    const status = jest.fn();

    const alert = await controller.alerts({ status } as never);

    expect(alert.status).toBe('down');
    expect(alert.down).toEqual(['pushDispatch', 'accountRetention']);
    expect(status).toHaveBeenCalledWith(503);
  });

  it('alerts on a deletion that has no purge date', async () => {
    const controller = await build({ accountRetention: { undated: 2 } }).then((ref) =>
      ref.get(HealthController),
    );
    const status = jest.fn();

    const alert = await controller.alerts({ status } as never);

    // The probe names the same check an overdue purge does: both mean the
    // retention mechanism is not doing what it was built to do, and the counts
    // on `/health/ready` say which one it is.
    expect(alert.down).toEqual(['accountRetention']);
    expect(status).toHaveBeenCalledWith(503);
  });

  it('does not carry backlog counts or provider state into the public alert', async () => {
    const controller = await build({
      accountRetention: { due: 3, oldestOverdueSeconds: 90_000, overdue: true },
    }).then((ref) => ref.get(HealthController));

    const alert = await controller.alerts({ status: jest.fn() } as never);

    // Only names and a timestamp: the endpoint is unauthenticated.
    expect(Object.keys(alert).sort()).toEqual(['checkedAt', 'down', 'status']);
  });

  it('reports undated deletions and fails the check for them', async () => {
    const controller = await build({
      accountRetention: {
        due: 2,
        undated: 5,
        oldestDueAt: '2026-11-01T00:00:00.000Z',
        oldestOverdueSeconds: 3600,
      },
    }).then((ref) => ref.get(HealthController));

    const report = await controller.ready();

    expect(report.accountRetention).toMatchObject({
      due: 2,
      oldestOverdueSeconds: 3600,
      // The undated cohort travels with the report so the console can show it
      // without running the SQL by hand.
      undated: 5,
    });
    // Not a backlog — nothing is owed on a row with no deadline — but it should
    // not exist: zero is the expected state once the backfill has run, and only
    // this check makes a writer that forgot the deadline reach a person.
    expect(report.checks.accountRetention).toBe('down');
  });

  it('marks retention down when an account is more than two sweeps past its purge date', async () => {
    const controller = await build({
      accountRetention: { due: 3, oldestOverdueSeconds: 90_000, overdue: true },
    }).then((ref) => ref.get(HealthController));

    const report = await controller.ready();

    // A missed erasure deadline is a compliance overrun, not an outage: the API
    // still serves members, but the silence is now visible.
    expect(report.status).toBe('ok');
    expect(report.checks.accountRetention).toBe('down');
  });

  it('reports an unreadable retention queue as down rather than as nothing overdue', async () => {
    const controller = await build({ accountRetention: null }).then((ref) =>
      ref.get(HealthController),
    );

    const report = await controller.ready();

    expect(report.accountRetention).toBeNull();
    expect(report.checks.accountRetention).toBe('down');
  });

  it('reports the push queue, so a dispatcher that stopped is visible', async () => {
    const controller = await build({
      push: true,
      pushBacklog: {
        due: 4,
        abandoned: 1,
        oldestAt: '2026-11-11T11:57:00.000Z',
        oldestAgeSeconds: 180,
      },
    }).then((ref) => ref.get(HealthController));

    const report = await controller.ready();

    expect(report.pushBacklog).toMatchObject({ due: 4, abandoned: 1, oldestAgeSeconds: 180 });
    expect(report.checks.pushDispatch).toBe('up');
  });

  it('marks push dispatch down when the oldest queued push is overdue', async () => {
    const controller = await build({
      push: true,
      pushBacklog: { due: 12, oldestAgeSeconds: 900, overdue: true },
    }).then((ref) => ref.get(HealthController));

    const report = await controller.ready();

    // Nothing threw and nothing is unconfigured: the timer that drains the queue
    // simply stopped, which no request and no log line would otherwise show.
    expect(report.status).toBe('ok');
    expect(report.checks.pushDispatch).toBe('down');
  });

  it('does not fault an undrained queue when push has no credentials', async () => {
    const controller = await build({
      push: false,
      pushBacklog: { due: 40, oldestAgeSeconds: 86_400, overdue: true },
    }).then((ref) => ref.get(HealthController));

    const report = await controller.ready();

    // Without FCM keys the dispatcher is correctly a no-op, so the queue growing
    // is a deployment state rather than a stopped timer. `push` names the cause.
    expect(report.checks.push).toBe('down');
    expect(report.checks.pushDispatch).toBe('up');
  });

  it('reports an unreadable queue as down rather than as an empty one', async () => {
    const controller = await build({ push: true, pushBacklog: null }).then((ref) =>
      ref.get(HealthController),
    );

    const report = await controller.ready();

    expect(report.pushBacklog).toBeNull();
    expect(report.checks.pushDispatch).toBe('down');
  });

  it('reports a charge that cannot be confirmed as its own state', async () => {
    const controller = await build({ payments: true, paymentWebhooks: false }).then((ref) =>
      ref.get(HealthController),
    );

    // Checkout works and the webhook does not: money can be taken and no unlock
    // granted. That is not "payments down", and reporting it as one bool would
    // hide it until a member complains.
    const report = await controller.ready();
    expect(report.checks.payments).toBe('up');
    expect(report.checks.paymentWebhooks).toBe('down');
  });

  it('reports a build that does not sell as off, not as awaiting credentials', async () => {
    const controller = await build({
      payments: false,
      paymentWebhooks: false,
      billingProvider: 'NONE',
      billingDisabledReason: 'Nothing can be paid for in this build.',
    }).then((ref) => ref.get(HealthController));

    const report = await controller.ready();

    // Razorpay keys absent and checkout switched off are both `down`-ish to a
    // boolean, and only one of them is a credential somebody can go and get.
    expect(report.checks.payments).toBe('off');
    expect(report.checks.paymentWebhooks).toBe('off');
    expect(report.checkout).toEqual({
      provider: 'NONE',
      disabledReason: 'Nothing can be paid for in this build.',
    });
    // `off` is not a failure: the API is ready to serve, it just cannot charge.
    expect(report.status).toBe('ok');
  });

  it('keeps a Razorpay build with no keys at down, so the missing key stays visible', async () => {
    const controller = await build({ payments: false, paymentWebhooks: false }).then((ref) =>
      ref.get(HealthController),
    );

    const report = await controller.ready();

    expect(report.checks.payments).toBe('down');
    expect(report.checks.paymentWebhooks).toBe('down');
    expect(report.checkout.disabledReason).toBeNull();
  });

  it('stays ready when no delivery provider is configured', async () => {
    const controller = await build().then((ref) => ref.get(HealthController));

    const report = await controller.ready();

    // A missing credential is a deployment state, not a fault: everything that
    // does not need the vendor still works.
    expect(report.status).toBe('ok');
    expect(report.checks.sms).toBe('down');
    expect(report.checks.email).toBe('down');
    expect(report.checks.push).toBe('down');
  });

  it('names which email value is missing, so a deploy says what to go and get', async () => {
    const noTemplate = await build({ email: false }).then((ref) => ref.get(HealthController));

    const noTemplateReport = await noTemplate.ready();

    // Neither value: `email` says a send cannot be attempted, and the pair has
    // to say which of the two the client still owes.
    expect(noTemplateReport.checks.email).toBe('down');
    expect(noTemplateReport.checks.emailTemplate).toBe('down');

    const noKey = await build({ email: false, emailTemplate: true }).then((ref) =>
      ref.get(HealthController),
    );

    const noKeyReport = await noKey.ready();

    // The template is set and the gateway is still unconfigured, so the authkey
    // is the value to fetch — the sender and the variable name are pinned.
    expect(noKeyReport.checks.email).toBe('down');
    expect(noKeyReport.checks.emailTemplate).toBe('up');
    // Like every provider check, neither state takes a working API out of
    // rotation: email is the only thing that does not work.
    expect(noKeyReport.status).toBe('ok');
  });

  it("reports today's verification-code attempts and sends, so the caps can be tuned", async () => {
    const controller = await build({
      otpBudget: { attempts: 132, sends: 97, undelivered: 35 },
    }).then((ref) => ref.get(HealthController));

    const report = await controller.ready();

    // The gap is the point: a day of attempts with a third of them undelivered is
    // an outage or an unconfigured provider, and a day near the per-number cap is
    // a cap that needs lifting.
    expect(report.otpBudget).toEqual({
      day: '2026-11-11',
      attempts: 132,
      sends: 97,
      undelivered: 35,
    });
  });

  it('reports an unreadable OTP count as null rather than as a quiet day', async () => {
    const controller = await build({ otpBudget: null }).then((ref) => ref.get(HealthController));

    const report = await controller.ready();

    expect(report.otpBudget).toBeNull();
  });

  it('reports the flag value so a console can show it', async () => {
    const controller = await build({ recommendations: 10 }).then((ref) =>
      ref.get(HealthController),
    );

    const report = await controller.ready();

    // A percentage is reported as such, not as "on": support answering "is For
    // You live?" needs to see the rollout, not a boolean.
    expect(report.flags).toEqual({ aiRecommendations: '10%' });
  });

  it('reports the server clock, and the process uptime', async () => {
    const controller = await build().then((ref) => ref.get(HealthController));

    const report = await controller.ready();

    expect(report.serverTime).toBe('2026-11-11T12:00:00.000Z');
    expect(report.uptimeSeconds).toBeGreaterThanOrEqual(0);
  });

  it('fails with the report attached when the database is not usable', async () => {
    const controller = await build({ database: false, sms: true }).then((ref) =>
      ref.get(HealthController),
    );

    await expect(controller.ready()).rejects.toBeInstanceOf(ServiceUnavailableException);
    await expect(controller.ready()).rejects.toMatchObject({
      response: {
        status: 'degraded',
        checks: { database: 'down', clock: 'up', sms: 'up' },
      },
    });
  });

  it('fails when the clock jumped, because expiry is priced against it', async () => {
    const controller = await build({ clock: false }).then((ref) => ref.get(HealthController));

    await expect(controller.ready()).rejects.toMatchObject({
      response: { status: 'degraded', checks: { database: 'up', clock: 'down' } },
    });
  });

  describe('the deployed revision', () => {
    const original = process.env.RENDER_GIT_COMMIT;

    afterEach(() => {
      if (original === undefined) delete process.env.RENDER_GIT_COMMIT;
      else process.env.RENDER_GIT_COMMIT = original;
    });

    it('reports the commit Render deployed, so production can be compared with main', async () => {
      process.env.RENDER_GIT_COMMIT = 'd1ff86e3c0bb5f30e1a7f3b0b0a1c55f4dfc1b2a';
      const controller = await build().then((ref) => ref.get(HealthController));

      await expect(controller.ready()).resolves.toMatchObject({
        revision: 'd1ff86e3c0bb5f30e1a7f3b0b0a1c55f4dfc1b2a',
      });
    });

    it('reports null where there is no deployed commit to report', async () => {
      delete process.env.RENDER_GIT_COMMIT;
      const controller = await build().then((ref) => ref.get(HealthController));

      const report = await controller.ready();

      expect(report.revision).toBeNull();
    });
  });

  it('hands the console the degraded report rather than an error', async () => {
    const health = (await build({ database: false })).get(HealthService);

    // The System status page is read to find out *what* is down, so the same
    // facts that make readiness fail have to survive as a 200 for it.
    await expect(health.report()).resolves.toMatchObject({
      status: 'degraded',
      checks: { database: 'down' },
    });
  });
});
