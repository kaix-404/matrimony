import { Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { VerificationGateway } from '../verification/verification.gateway';
import { SmsGateway } from '../sms/sms.gateway';
import { EmailGateway } from '../email/email.gateway';
import { PushGateway } from '../push/push.gateway';
import { isCheckoutDisabled, PaymentGateway } from '../payments/payment.gateway';
import { FeatureFlagsService } from '../common/features/feature-flags.service';

/** Which integrations are switched on, as the gateways themselves see it. */
export interface ProviderReadiness {
  identityVerification: boolean;
  sms: boolean;
  email: boolean;
  /** Whether the template id is set, apart from whether the gateway is. */
  emailTemplate: boolean;
  push: boolean;
  payments: boolean;
  /** Listed separately: a charge that cannot be confirmed grants nothing. */
  paymentWebhooks: boolean;
}

/**
 * A build that does not sell, and why.
 *
 * BILLING_PROVIDER=NONE is a free directory. It is not waiting for a payment
 * credential it would never use, so it gets a line of its own rather than a
 * place in the list of credentials — which is what this object exists to carry.
 */
export interface CheckoutOffState {
  provider: string;
  reason: string;
}

const PROVIDERS: { name: string; key: keyof ProviderReadiness }[] = [
  { name: 'identity verification', key: 'identityVerification' },
  { name: 'sms', key: 'sms' },
  { name: 'email', key: 'email' },
  { name: 'push', key: 'push' },
  { name: 'payments', key: 'payments' },
  { name: 'payment webhooks', key: 'paymentWebhooks' },
];

/** The two entries that describe selling something, in either half. */
const PAYMENT_KEYS: (keyof ProviderReadiness)[] = ['payments', 'paymentWebhooks'];

/**
 * One line naming the providers that are on and the ones still waiting on keys.
 *
 * Pure and separate from the logger so the wording is testable without capturing
 * log output. The two lists are printed as names rather than as flags because
 * this line is read by a person looking at a deploy log, usually while asking
 * "did the client's credentials go in?".
 *
 * `checkoutOff` is the answer to a different question, and getting it wrong is
 * what this parameter exists to prevent: a build whose provider is NONE or PLAY
 * has no payments credential to wait for, so listing payments as awaiting one
 * sends the reader looking for a key that would change nothing.
 */
export function describeProviderReadiness(
  readiness: ProviderReadiness,
  checkoutOff: CheckoutOffState | null = null,
): string {
  const providers = checkoutOff
    ? PROVIDERS.filter(({ key }) => !PAYMENT_KEYS.includes(key))
    : PROVIDERS;
  const configured = providers.filter(({ key }) => readiness[key]).map(({ name }) => name);
  // Email is spelled with the value that is actually missing: the gateway needs
  // four, so the bare name sent a reader after the authkey when the template id
  // was the one absent. The sender and the variable name are blueprint pins, so
  // those are the only two it can be.
  const awaiting = providers
    .filter(({ key }) => !readiness[key])
    .map(({ name, key }) =>
      key === 'email' ? `email (${readiness.emailTemplate ? 'authkey' : 'template id'})` : name,
    );

  const parts: string[] = [];
  if (awaiting.length === 0) {
    parts.push(`Providers all configured: ${configured.join(', ')}.`);
  } else if (configured.length === 0) {
    parts.push(`Providers awaiting credentials: ${awaiting.join(', ')}.`);
  } else {
    parts.push(
      `Providers configured: ${configured.join(', ')}. Awaiting credentials: ${awaiting.join(', ')}.`,
    );
  }

  if (checkoutOff) {
    parts.push(
      `Checkout switched off (BILLING_PROVIDER=${checkoutOff.provider}): ${checkoutOff.reason}`,
    );
  }

  return parts.join(' ');
}

/**
 * Writes what this deployment is actually switched on for, once at boot: the
 * providers, then the feature flags.
 *
 * The readiness route answers the same question about providers, but only while
 * someone is watching — "was email on when that build went out?" is usually asked
 * days later, from a Render log. The flag line exists for the same reason and
 * closed a real gap: the recommendations flag was claimed as a 10% rollout while
 * the deployment declared nothing at all, and no surface anywhere could settle it.
 *
 * Boot-time is enough because both come from the environment: a credential or a
 * flag change is a redeploy, and every redeploy writes fresh lines.
 */
@Injectable()
export class ProviderReadinessReporter implements OnApplicationBootstrap {
  private readonly logger = new Logger(ProviderReadinessReporter.name);

  constructor(
    private readonly verification: VerificationGateway,
    private readonly sms: SmsGateway,
    private readonly email: EmailGateway,
    private readonly push: PushGateway,
    private readonly payments: PaymentGateway,
    private readonly flags: FeatureFlagsService,
  ) {}

  onApplicationBootstrap(): void {
    this.logger.log(
      describeProviderReadiness(
        {
          identityVerification: this.verification.configured,
          sms: this.sms.configured,
          email: this.email.configured,
          emailTemplate: this.email.templateConfigured,
          push: this.push.configured,
          payments: this.payments.configured,
          paymentWebhooks: this.payments.webhookConfigured,
        },
        this.checkoutOff(),
      ),
    );
    this.logger.log(`Feature flags: recommendations ${this.flags.describe('aiRecommendations')}.`);
  }

  /** The provider that does not sell, or null for one that does. */
  private checkoutOff(): CheckoutOffState | null {
    if (!isCheckoutDisabled(this.payments)) return null;
    return {
      provider: this.payments.provider,
      reason: this.payments.disabledReason ?? 'checkout is disabled in this build.',
    };
  }
}
