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
 *   BILLING_PROVIDER=PLAY      Google Play Billing
 *
 * Three implementations of one interface, `PaymentGateway`, so nothing below
 * this file knows which one it has. The service already treats the gateway as a
 * source of assertions about money and re-checks every amount against its own
 * snapshot, which is why adding a provider is a binding change rather than a
 * rewrite.
 *
 * PLAY is the one that does not fit the order-then-webhook shape, and says so
 * instead of pretending: Google's own sheet starts a Play purchase, so no vendor
 * order is created here, and the proof of payment is a purchase token read back
 * from the Play Developer API. `createOrder` therefore mints a local reference
 * and `verifyPurchase` is what settles it — the same amount check, the same
 * guarded transition and the same unlock as a Razorpay capture, reached through
 * the one entry point that provider has.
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
import { PlayPurchasesClient, type PlayPurchase } from './play.purchases';

/** The settings the port reads. Structural so a test can pass a literal. */
export type BillingEnv = Pick<
  Env,
  | 'BILLING_PROVIDER'
  | 'RAZORPAY_KEY_ID'
  | 'RAZORPAY_KEY_SECRET'
  | 'RAZORPAY_WEBHOOK_SECRET'
  | 'PLAY_PACKAGE_NAME'
  | 'PLAY_SERVICE_ACCOUNT_JSON'
  | 'PLAY_PRODUCT_SETUP_FEE'
  | 'PLAY_PRODUCT_UNLOCK_BELOW_2CR'
  | 'PLAY_PRODUCT_UNLOCK_TWO_CR_TO_FIVE_CR'
  | 'PLAY_PRODUCT_UNLOCK_FIVE_CR_TO_TEN_CR'
  | 'PLAY_PRODUCT_UNLOCK_ABOVE_10CR'
>;

/** The net-worth bands, as the schema's category keys spell them. */
export const PLAY_UNLOCK_BANDS = [
  'BELOW_2CR',
  'TWO_CR_TO_FIVE_CR',
  'FIVE_CR_TO_TEN_CR',
  'ABOVE_10CR',
] as const;

export interface PlayBillingConfig {
  /** The application id the products belong to. */
  packageName: string | undefined;
  /** A service account with the Android Publisher API enabled, as one JSON line. */
  serviceAccountJson: string | undefined;
  /** Product id for the one-time setup fee. */
  setupFeeProductId: string | undefined;
  /**
   * Product id per band. Play prices a *product*, so each band needs its own:
   * one unlock product could only ever charge one of the four prices.
   */
  unlockProductIds: Record<string, string | undefined>;
  /** Overridable for tests. */
  tokenUrl?: string;
  /** Overridable for tests. */
  baseUrl?: string;
  /** Overridable for tests. */
  timeoutMs?: number;
}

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
 * Google Play Billing.
 *
 * The app opens Google's sheet and comes back with a purchase token; this
 * provider turns that token into an answer. It cannot charge, and does not try:
 * `createOrder` mints the local reference a settlement is recorded against, and
 * the money moves only inside Play's sheet.
 *
 * A build with no service account refuses rather than granting on an unverified
 * token — the whole point of verification is that a token is a string the app
 * could have invented.
 */
export class PlayBillingPaymentGateway extends PaymentGateway {
  readonly provider = 'PLAY' as const;
  /**
   * Null, because a Play build sells. A missing service account is a deployment
   * gap rather than a product decision, and `configured` reports it as one.
   */
  readonly disabledReason = null;
  readonly configured: boolean;
  /**
   * The credential that reads a purchase is the one that proves it, so wherever
   * this build can start a checkout it can also confirm one. The interface keeps
   * the two fields apart because Razorpay's fail independently; here they are
   * one fact, and reporting "payments up, webhooks down" would describe a
   * Razorpay failure this build cannot have.
   */
  readonly webhookConfigured: boolean;
  private readonly logger = new Logger(PlayBillingPaymentGateway.name);
  private readonly client: PlayPurchasesClient;
  private readonly products: { setupFee: string; unlock: Map<string, string> };

  constructor(config: PlayBillingConfig) {
    super();
    this.client = new PlayPurchasesClient({
      serviceAccountJson: config.serviceAccountJson,
      packageName: config.packageName,
      tokenUrl: config.tokenUrl,
      baseUrl: config.baseUrl,
      timeoutMs: config.timeoutMs,
    });
    this.products = {
      setupFee: stringId(config.setupFeeProductId),
      unlock: new Map(
        PLAY_UNLOCK_BANDS.map((band) => [band, stringId(config.unlockProductIds[band])]),
      ),
    };
    this.configured = this.client.configured;
    this.webhookConfigured = this.client.configured;
    if (!this.configured) {
      this.logger.error(
        'BILLING_PROVIDER=PLAY without PLAY_SERVICE_ACCOUNT_JSON and PLAY_PACKAGE_NAME: ' +
          'checkout will refuse until the service account is in place.',
      );
    }
  }

  /**
   * The Play product that sells this purchase, or '' when this build has no id
   * for it.
   *
   * Resolved here rather than taken from the buyer, because the product id is
   * what binds a token to a price: a client that could name its own product
   * could pay for the cheapest band and be granted the dearest.
   */
  productIdFor(purpose: string, category: string | null): string {
    if (purpose === 'SETUP_FEE') return this.products.setupFee;
    return category ? (this.products.unlock.get(category) ?? '') : '';
  }

  /** Ask Google whether this token is a purchase of this product. */
  verifyPurchase(productId: string, purchaseToken: string): Promise<PlayPurchase> {
    return this.client.getPurchase(productId, purchaseToken);
  }

  /** Stop Play refunding a purchase whose entitlement is already committed. */
  acknowledgePurchase(productId: string, purchaseToken: string): Promise<void> {
    return this.client.acknowledge(productId, purchaseToken);
  }

  publishableKeyId(): string {
    return '';
  }

  verifyWebhookSignature(): boolean {
    return false;
  }

  /**
   * Mint the reference a Play purchase settles against.
   *
   * No vendor call: Google's sheet has not run yet, and the payment row has to
   * exist first so the price is snapshotted before any money moves. The
   * reference is derived from our own Payment id, which makes it unique, stable
   * across a retry, and meaningless outside this API.
   */
  async createOrder(input: CreateGatewayOrderInput): Promise<GatewayOrder> {
    if (!this.configured) {
      throw new Error(
        'Play Billing is not configured; the purchase could not be verified, so no order was opened.',
      );
    }
    return {
      gatewayOrderId: playOrderReference(input.receipt),
      amountMinor: input.amountMinor,
      currency: input.currency,
    };
  }

  async fetchOrderPayments(_gatewayOrderId: string): Promise<GatewayPayment[]> {
    throw new Error('Play Billing has no order-payments read; a purchase is proven by its token.');
  }
}

/**
 * The local order id a Play purchase is recorded against.
 *
 * Prefixed so a stored reference says which provider it belongs to. Nothing
 * parses it back apart from the settlement lookup, which only needs it to match.
 */
export function playOrderReference(paymentId: string): string {
  return `play:${paymentId}`;
}

/**
 * The Play provider, or null for a build that sells another way.
 *
 * Needed because Play's settlement has an entry point the other providers do not
 * — a purchase token — and only this provider has it.
 *
 * Structural rather than `instanceof` for the same reason the port is abstract:
 * a test substitutes its own gateway, and the capability is what is being asked
 * about, not the class. A build that is not `PLAY` cannot answer yes by
 * accident, because the provider is checked too.
 */
export function asPlayBilling(gateway: PaymentGateway): PlayBillingPaymentGateway | null {
  const candidate = gateway as Partial<PlayBillingPaymentGateway>;
  const isPlayGateway =
    gateway.provider === 'PLAY' &&
    typeof candidate.productIdFor === 'function' &&
    typeof candidate.verifyPurchase === 'function' &&
    typeof candidate.acknowledgePurchase === 'function';
  return isPlayGateway ? (gateway as PlayBillingPaymentGateway) : null;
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
      return new PlayBillingPaymentGateway({
        packageName: env.PLAY_PACKAGE_NAME,
        serviceAccountJson: env.PLAY_SERVICE_ACCOUNT_JSON,
        setupFeeProductId: env.PLAY_PRODUCT_SETUP_FEE,
        unlockProductIds: {
          BELOW_2CR: env.PLAY_PRODUCT_UNLOCK_BELOW_2CR,
          TWO_CR_TO_FIVE_CR: env.PLAY_PRODUCT_UNLOCK_TWO_CR_TO_FIVE_CR,
          FIVE_CR_TO_TEN_CR: env.PLAY_PRODUCT_UNLOCK_FIVE_CR_TO_TEN_CR,
          ABOVE_10CR: env.PLAY_PRODUCT_UNLOCK_ABOVE_10CR,
        },
      });

    case 'RAZORPAY':
      return new RazorpayPaymentGateway(
        env.RAZORPAY_KEY_ID,
        env.RAZORPAY_KEY_SECRET,
        env.RAZORPAY_WEBHOOK_SECRET,
      );
  }
}

function stringId(value: string | undefined): string {
  return typeof value === 'string' ? value.trim() : '';
}
