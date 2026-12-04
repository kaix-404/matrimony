import { Logger } from '@nestjs/common';
import {
  describeProviderReadiness,
  ProviderReadinessReporter,
  type CheckoutOffState,
} from './provider-readiness.reporter';
import { FeatureFlagsService } from '../common/features/feature-flags.service';
import type { Env } from '../config/env';
import type { VerificationGateway } from '../verification/verification.gateway';
import type { SmsGateway } from '../sms/sms.gateway';
import type { EmailGateway } from '../email/email.gateway';
import type { PushGateway } from '../push/push.gateway';
import type { BillingProviderId, PaymentGateway } from '../payments/payment.gateway';

/**
 * The boot lines are how a deploy is checked after the fact, so they have to name
 * what is on and what is missing rather than print booleans a reader has to
 * decode — and they have to say it about the flags too, because a flag claimed in
 * a status report but absent from the deployment is exactly the confusion this
 * exists to prevent.
 *
 * They also have to keep a build that does not sell apart from one waiting on a
 * key: BILLING_PROVIDER=NONE and PLAY are the first, and calling them "awaiting
 * credentials" is the misreading this suite pins.
 */
function flagService(value: boolean | number): FeatureFlagsService {
  return new FeatureFlagsService({ FEATURE_AI_RECOMMENDATIONS: value } as unknown as Env);
}

interface GatewayState {
  identityVerification: boolean;
  sms: boolean;
  email: boolean;
  /** Whether the template id is set, apart from the gateway's own state. */
  emailTemplate: boolean;
  push: boolean;
  payments: boolean;
  paymentWebhooks: boolean;
  /** When set, the build runs a provider that cannot charge. */
  disabledReason?: string;
  provider?: BillingProviderId;
}

function makeReporter(state: GatewayState, flags: FeatureFlagsService): ProviderReadinessReporter {
  return new ProviderReadinessReporter(
    { configured: state.identityVerification } as VerificationGateway,
    { configured: state.sms } as SmsGateway,
    { configured: state.email, templateConfigured: state.emailTemplate } as EmailGateway,
    { configured: state.push } as PushGateway,
    {
      configured: state.payments,
      webhookConfigured: state.paymentWebhooks,
      provider: state.provider ?? 'RAZORPAY',
      disabledReason: state.disabledReason ?? null,
    } as PaymentGateway,
    flags,
  );
}

const MIXED: GatewayState = {
  identityVerification: true,
  sms: true,
  email: false,
  emailTemplate: false,
  push: true,
  payments: true,
  paymentWebhooks: false,
};
const ALL_ON: GatewayState = {
  identityVerification: true,
  sms: true,
  email: true,
  emailTemplate: true,
  push: true,
  payments: true,
  paymentWebhooks: true,
};
const ALL_OFF: GatewayState = {
  identityVerification: false,
  sms: false,
  email: false,
  emailTemplate: false,
  push: false,
  payments: false,
  paymentWebhooks: false,
};

describe('describeProviderReadiness', () => {
  it('lists the providers that are on and the ones still waiting', () => {
    // A charge that cannot be confirmed is called out separately: it is the one
    // state where a deployment takes money and grants nothing.
    expect(describeProviderReadiness(MIXED)).toBe(
      'Providers configured: identity verification, sms, push, payments. Awaiting credentials: email (template id), payment webhooks.',
    );
  });

  it('names the email value that is missing, not just email', () => {
    // The template id is the value the client still sends; the authkey is the
    // one an operator fetches. Both printed as "email" before this, which sent
    // the reader to the wrong half of the dashboard.
    const noTemplate: GatewayState = { ...ALL_ON, email: false, emailTemplate: false };
    expect(describeProviderReadiness(noTemplate)).toBe(
      'Providers configured: identity verification, sms, push, payments, payment webhooks. ' +
        'Awaiting credentials: email (template id).',
    );

    const noKey: GatewayState = { ...ALL_ON, email: false, emailTemplate: true };
    expect(describeProviderReadiness(noKey)).toBe(
      'Providers configured: identity verification, sms, push, payments, payment webhooks. ' +
        'Awaiting credentials: email (authkey).',
    );
  });

  it('says so plainly when everything is configured', () => {
    expect(describeProviderReadiness(ALL_ON)).toBe(
      'Providers all configured: identity verification, sms, email, push, payments, payment webhooks.',
    );
  });

  it('says so plainly when nothing is configured', () => {
    expect(describeProviderReadiness(ALL_OFF)).toBe(
      'Providers awaiting credentials: identity verification, sms, email (template id), push, payments, payment webhooks.',
    );
  });

  it('never files payments under awaiting credentials in a build that does not sell', () => {
    const off: CheckoutOffState = {
      provider: 'NONE',
      reason: 'Nothing can be paid for in this build.',
    };

    const line = describeProviderReadiness(ALL_OFF, off);

    expect(line).not.toContain('payments');
    expect(line).toBe(
      'Providers awaiting credentials: identity verification, sms, email (template id), push. ' +
        'Checkout switched off (BILLING_PROVIDER=NONE): Nothing can be paid for in this build.',
    );
    // The setting is named once. Repeating it in the reason is the stutter this
    // pins: "Checkout switched off (NONE): Checkout is switched off (NONE)".
    expect(line.match(/switched off/gi)).toHaveLength(1);
  });

  it('names the provider and its reason when everything else is configured', () => {
    // NONE is the one provider that can be switched off now that Play Billing
    // verifies its purchases, so the wording is pinned against that build.
    const off: CheckoutOffState = {
      provider: 'NONE',
      reason: 'Nothing can be paid for in this build.',
    };

    expect(describeProviderReadiness(ALL_ON, off)).toBe(
      'Providers all configured: identity verification, sms, email, push. ' +
        'Checkout switched off (BILLING_PROVIDER=NONE): Nothing can be paid for in this build.',
    );
  });
});

describe('ProviderReadinessReporter', () => {
  it('logs the provider state and the flag value at boot', () => {
    const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);

    makeReporter(
      {
        identityVerification: true,
        sms: false,
        email: false,
        emailTemplate: false,
        push: true,
        payments: false,
        paymentWebhooks: false,
      },
      flagService(false),
    ).onApplicationBootstrap();

    expect(log).toHaveBeenCalledTimes(2);
    expect(log).toHaveBeenNthCalledWith(
      1,
      'Providers configured: identity verification, push. Awaiting credentials: sms, email (template id), payments, payment webhooks.',
    );
    expect(log).toHaveBeenNthCalledWith(2, 'Feature flags: recommendations off.');
    log.mockRestore();
  });

  it('reads the gateway, so a disabled build is reported as switched off at boot', () => {
    const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);

    makeReporter(
      {
        identityVerification: true,
        sms: true,
        email: false,
        emailTemplate: false,
        push: true,
        payments: false,
        paymentWebhooks: false,
        provider: 'NONE',
        disabledReason: 'Nothing can be paid for in this build.',
      },
      flagService(false),
    ).onApplicationBootstrap();

    const line = log.mock.calls[0]?.[0] as string;
    expect(line).toContain('Awaiting credentials: email (template id).');
    expect(line).toContain('Checkout switched off (BILLING_PROVIDER=NONE)');
    // The one thing it must not say: that payments is waiting for a key.
    expect(line).not.toContain('payments');
    log.mockRestore();
  });

  it('records a rollout as its percentage, not as "on"', () => {
    const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);

    makeReporter(ALL_ON, flagService(10)).onApplicationBootstrap();

    expect(log).toHaveBeenNthCalledWith(2, 'Feature flags: recommendations 10%.');
    log.mockRestore();
  });

  it('records a fully enabled flag as on', () => {
    const log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);

    makeReporter(ALL_ON, flagService(true)).onApplicationBootstrap();

    expect(log).toHaveBeenNthCalledWith(2, 'Feature flags: recommendations on.');
    log.mockRestore();
  });
});
