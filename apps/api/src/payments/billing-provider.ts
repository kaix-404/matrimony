/**
 * The checkout port, and the three providers behind it.
 *
 * `docs/plan/` and the launch review keep running into the same wall: the app
 * sells two digital things (a contact unlock and the setup fee), Google Play
 * requires its own billing for both, and the commercial decision about which
 * route to take is the client's. That decision should not decide which binary we
 * can build, so it is a setting instead of a branch:
 *
 *   BILLING_PROVIDER=RAZORPAY  the live provider today, unchanged
 *   BILLING_PROVIDER=NONE      no checkout at all: a free directory build
 *   BILLING_PROVIDER=PLAY      Google Play Billing (see the caveat below)
 *
 * Three implementations of one interface, `PaymentGateway`, so nothing below
 * this file knows which one it has. The service already treats the gateway as a
 * source of assertions about money and re-checks every amount against its own
 * snapshot, which is why adding a provider is a binding change rather than a
 * rewrite.
 *
 * PLAY is honest about where it stands: a Play purchase is started by Google's
 * own sheet, and the API's side of it is verifying a purchase token against the
 * Play Developer API. That verification is not written yet, so this provider
 * refuses rather than granting an entitlement it has not proved. Selecting it
 * therefore produces a build that boots, reports payments as unavailable, and
 * fails checkout closed — useful for a Play submission that ships without
 * in-app purchases, and the seam the real implementation will slot into.
 */

import { Logger } from '@nestjs/common';
import type { Env } from '../config/env';
import {
  PaymentGateway,
  RazorpayPaymentGateway,
  type CreateGatewayOrderInput,
  type GatewayOrder,
  type GatewayPayment,
} from './payment.gateway';

/** The settings the port reads. Structural so a test can pass a literal. */
export type BillingEnv = Pick<
  Env,
  'BILLING_PROVIDER' | 'RAZORPAY_KEY_ID' | 'RAZORPAY_KEY_SECRET' | 'RAZORPAY_WEBHOOK_SECRET'
>;

/**
 * A build with checkout switched off.
 *
 * Not the same thing as Razorpay without credentials: this is a deliberate
 * product state (a free directory), so the refusal names the setting rather than
 * blaming a missing key. Everything that reads a gateway keeps working; nothing
 * can be charged.
 */
export class DisabledPaymentGateway extends PaymentGateway {
  readonly provider = 'NONE' as const;
  readonly configured = false;
  readonly webhookConfigured = false;
  // A consequence, not a restatement: the boot line already names the setting,
  // and repeating it there read as "Checkout switched off (NONE): Checkout is
  // switched off (NONE)".
  readonly disabledReason = 'Nothing can be paid for in this build.';

  publishableKeyId(): string {
    return '';
  }

  verifyWebhookSignature(): boolean {
    return false;
  }

  async createOrder(_input: CreateGatewayOrderInput): Promise<GatewayOrder> {
    throw new Error('Checkout is switched off in this build (BILLING_PROVIDER=NONE)');
  }

  async fetchOrderPayments(_gatewayOrderId: string): Promise<GatewayPayment[]> {
    throw new Error('Checkout is switched off in this build (BILLING_PROVIDER=NONE)');
  }
}

/**
 * Google Play Billing, selected but not yet able to verify a purchase.
 *
 * Written as a provider rather than omitted so a Play build has somewhere to
 * point: the entitlement path will verify a purchase token with the Play
 * Developer API, and until that exists refusing is the only safe answer — the
 * alternative is granting an unlock on a string a client sent.
 */
export class PlayBillingPaymentGateway extends PaymentGateway {
  readonly provider = 'PLAY' as const;
  readonly configured = false;
  readonly webhookConfigured = false;
  readonly disabledReason =
    'Play Billing purchase verification is not implemented, so nothing can be paid for yet.';

  publishableKeyId(): string {
    return '';
  }

  verifyWebhookSignature(): boolean {
    return false;
  }

  async createOrder(_input: CreateGatewayOrderInput): Promise<GatewayOrder> {
    throw new Error(
      'Play Billing purchases are confirmed by Google Play, not by an order created here; ' +
        'server-side purchase verification is not implemented in this build.',
    );
  }

  async fetchOrderPayments(_gatewayOrderId: string): Promise<GatewayPayment[]> {
    throw new Error('Play Billing has no order-payments read; reconciliation needs the Play API.');
  }
}

/**
 * The one place the setting becomes an implementation.
 *
 * Used by `PaymentsModule` (the provider that charges) and by `HealthModule`
 * (the provider that only answers whether credentials are present), so the two
 * cannot disagree about which build this is.
 */
export function createPaymentGateway(
  env: BillingEnv,
  logger = new Logger('PaymentGateway'),
): PaymentGateway {
  // Read defensively for the same reason the review-account settings are: boot
  // helpers and test fixtures build an ENV by hand without every key, and a
  // missing provider setting must mean "the provider we already had" rather
  // than a gateway that is `undefined` at the first checkout.
  const provider = env.BILLING_PROVIDER ?? 'RAZORPAY';

  switch (provider) {
    case 'NONE':
      logger.warn('BILLING_PROVIDER=NONE — checkout is switched off; nothing can be charged.');
      return new DisabledPaymentGateway();

    case 'PLAY':
      logger.error(
        'BILLING_PROVIDER=PLAY — Play Billing purchase verification is not implemented; ' +
          'checkout will refuse and no unlock can be granted.',
      );
      return new PlayBillingPaymentGateway();

    case 'RAZORPAY':
      return new RazorpayPaymentGateway(
        env.RAZORPAY_KEY_ID,
        env.RAZORPAY_KEY_SECRET,
        env.RAZORPAY_WEBHOOK_SECRET,
      );
  }
}
