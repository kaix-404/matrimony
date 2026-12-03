import { Logger } from '@nestjs/common';
import {
  asPlayBilling,
  createPaymentGateway,
  DisabledPaymentGateway,
  playOrderReference,
  PlayBillingPaymentGateway,
} from './billing-provider';
import { RazorpayPaymentGateway } from './payment.gateway';

/**
 * The checkout port is the thing that stops the Play submission waiting on a
 * commercial decision, so what is tested here is the selection itself: the
 * default keeps today's provider, `NONE` produces a build that refuses to charge
 * instead of one that cannot boot, and `PLAY` starts a purchase locally and reads
 * it back from Google rather than taking the app's word for it.
 *
 * The logger is silenced because the unconfigured branches log by design; a
 * passing suite should not print them.
 */
const quiet = { warn: jest.fn(), error: jest.fn(), log: jest.fn() } as unknown as Logger;

const RAZORPAY_ENV = {
  BILLING_PROVIDER: 'RAZORPAY' as const,
  RAZORPAY_KEY_ID: 'rzp_test_key',
  RAZORPAY_KEY_SECRET: 'secret',
  RAZORPAY_WEBHOOK_SECRET: 'whsec',
};

const SERVICE_ACCOUNT = JSON.stringify({
  type: 'service_account',
  client_email: 'play-reader@project.iam.gserviceaccount.com',
  private_key: 'test-private-key-not-used-to-sign',
});

const PLAY_ENV = {
  ...RAZORPAY_ENV,
  BILLING_PROVIDER: 'PLAY' as const,
  PLAY_PACKAGE_NAME: 'com.example.matrimony',
  PLAY_SERVICE_ACCOUNT_JSON: SERVICE_ACCOUNT,
  PLAY_PRODUCT_SETUP_FEE: 'setup_fee',
  PLAY_PRODUCT_UNLOCK_BELOW_2CR: 'unlock_below_2cr',
  PLAY_PRODUCT_UNLOCK_TWO_CR_TO_FIVE_CR: 'unlock_two_to_five',
  PLAY_PRODUCT_UNLOCK_FIVE_CR_TO_TEN_CR: 'unlock_five_to_ten',
  PLAY_PRODUCT_UNLOCK_ABOVE_10CR: 'unlock_above_ten',
};

const ORDER = {
  amountMinor: 11682,
  currency: 'INR',
  receipt: 'pay_1',
  notes: { purpose: 'UNLOCK' },
};

describe('createPaymentGateway', () => {
  it('builds the Razorpay gateway when RAZORPAY is selected', () => {
    const gateway = createPaymentGateway(RAZORPAY_ENV, quiet);

    expect(gateway).toBeInstanceOf(RazorpayPaymentGateway);
    expect(gateway.provider).toBe('RAZORPAY');
    expect(gateway.configured).toBe(true);
    expect(gateway.webhookConfigured).toBe(true);
    expect(gateway.disabledReason).toBeNull();
    // The publishable key is the same one the SDK was built with, so a client
    // opening checkout is not handed a key from another build.
    expect(gateway.publishableKeyId()).toBe('rzp_test_key');
  });

  it('keeps the Razorpay gateway unconfigured, not disabled, when the keys are absent', () => {
    const gateway = createPaymentGateway(
      { ...RAZORPAY_ENV, RAZORPAY_KEY_ID: '', RAZORPAY_KEY_SECRET: '' },
      quiet,
    );

    // A missing credential is a deployment gap; a disabled build is a product
    // decision. The two must stay distinguishable in readiness reporting.
    expect(gateway.configured).toBe(false);
    expect(gateway.disabledReason).toBeNull();
  });

  it('builds the switched-off provider for NONE', () => {
    const gateway = createPaymentGateway({ ...RAZORPAY_ENV, BILLING_PROVIDER: 'NONE' }, quiet);

    expect(gateway).toBeInstanceOf(DisabledPaymentGateway);
    expect(gateway.provider).toBe('NONE');
    expect(gateway.configured).toBe(false);
    // The reason is the consequence; naming the setting again is the boot
    // line's job, and doing both there read as a stutter.
    expect(gateway.disabledReason).toBe('Nothing can be paid for in this build.');
  });

  it('builds a configured Play provider for PLAY', () => {
    const gateway = createPaymentGateway(PLAY_ENV, quiet) as PlayBillingPaymentGateway;

    expect(gateway).toBeInstanceOf(PlayBillingPaymentGateway);
    expect(gateway.provider).toBe('PLAY');
    expect(gateway.configured).toBe(true);
    // The credential that reads a purchase is the one that proves it, so the two
    // readiness checks are one fact in this build.
    expect(gateway.webhookConfigured).toBe(true);
    // A Play build sells: it is not a switched-off build.
    expect(gateway.disabledReason).toBeNull();
    expect(gateway.publishableKeyId()).toBe('');
  });

  it('treats a PLAY build with no service account as a deployment gap', () => {
    const gateway = createPaymentGateway(
      { ...PLAY_ENV, PLAY_SERVICE_ACCOUNT_JSON: '' },
      quiet,
    ) as PlayBillingPaymentGateway;

    expect(gateway.configured).toBe(false);
    // Not `disabledReason`: a free directory is a decision, a missing service
    // account is something somebody can fix.
    expect(gateway.disabledReason).toBeNull();
  });

  it('never reports Razorpay credentials as usable in a build that does not sell', () => {
    // The keys are present; the provider, not the credentials, decides.
    const none = createPaymentGateway({ ...RAZORPAY_ENV, BILLING_PROVIDER: 'NONE' }, quiet);
    expect(none.configured).toBe(false);
    expect(none.webhookConfigured).toBe(false);
    expect(none.publishableKeyId()).toBe('');

    const play = createPaymentGateway({ ...PLAY_ENV, PLAY_SERVICE_ACCOUNT_JSON: '' }, quiet);
    expect(play.publishableKeyId()).toBe('');
  });
});

describe('PlayBillingPaymentGateway', () => {
  function gateway() {
    return createPaymentGateway(PLAY_ENV, quiet) as PlayBillingPaymentGateway;
  }

  it('maps each purchase to the product this build configured', () => {
    // Each band is its own product because Play prices a product, not an order;
    // a single unlock product could only ever charge one of the four prices.
    expect(gateway().productIdFor('UNLOCK', 'BELOW_2CR')).toBe('unlock_below_2cr');
    expect(gateway().productIdFor('UNLOCK', 'TWO_CR_TO_FIVE_CR')).toBe('unlock_two_to_five');
    expect(gateway().productIdFor('UNLOCK', 'FIVE_CR_TO_TEN_CR')).toBe('unlock_five_to_ten');
    expect(gateway().productIdFor('UNLOCK', 'ABOVE_10CR')).toBe('unlock_above_ten');
    expect(gateway().productIdFor('SETUP_FEE', null)).toBe('setup_fee');
    // A band nobody configured is refused rather than charged at another price.
    expect(gateway().productIdFor('UNLOCK', 'UNKNOWN_BAND')).toBe('');
    expect(gateway().productIdFor('UNLOCK', null)).toBe('');
  });

  it('opens a local order instead of calling a vendor', async () => {
    const order = await gateway().createOrder(ORDER);

    // Nothing has been paid yet: Google's sheet has not run. The reference is
    // derived from our own payment id so the settlement lookup can find the row.
    expect(order.gatewayOrderId).toBe('play:pay_1');
    expect(order.gatewayOrderId).toBe(playOrderReference('pay_1'));
    expect(order.amountMinor).toBe(11682);
  });

  it('refuses to open an order when it could not verify the purchase', async () => {
    const unconfigured = createPaymentGateway({ ...PLAY_ENV, PLAY_PACKAGE_NAME: '' }, quiet);

    // Opening an order a Play build cannot verify would take money and grant
    // nothing, which is the one failure this provider exists to prevent.
    await expect(unconfigured.createOrder(ORDER)).rejects.toThrow(/not configured/);
  });

  it('rejects every webhook signature', () => {
    // Play sends no webhooks; a signature is not how a Play purchase is proven.
    expect(gateway().verifyWebhookSignature('{"event":"payment.captured"}', 'deadbeef')).toBe(
      false,
    );
    expect(gateway().verifyWebhookSignature('{"event":"payment.captured"}', undefined)).toBe(false);
  });

  it('has no order-payments read for reconciliation to sweep', async () => {
    await expect(gateway().fetchOrderPayments('play:pay_1')).rejects.toThrow();
  });
});

describe('asPlayBilling', () => {
  it('answers only for a Play build', () => {
    expect(asPlayBilling(createPaymentGateway(PLAY_ENV, quiet))).toBeInstanceOf(
      PlayBillingPaymentGateway,
    );
    expect(asPlayBilling(createPaymentGateway(RAZORPAY_ENV, quiet))).toBeNull();
    expect(
      asPlayBilling(createPaymentGateway({ ...RAZORPAY_ENV, BILLING_PROVIDER: 'NONE' }, quiet)),
    ).toBeNull();
  });
});

describe('providers that do not sell', () => {
  it('NONE refuses to create and to read an order', async () => {
    const gateway = new DisabledPaymentGateway();

    await expect(gateway.createOrder(ORDER)).rejects.toThrow();
    await expect(gateway.fetchOrderPayments('order_1')).rejects.toThrow();
    // Any signature is refused, including one that would be valid for Razorpay:
    // the secret belongs to a provider this build is not running.
    expect(gateway.verifyWebhookSignature('{"event":"payment.captured"}', 'deadbeef')).toBe(false);
  });
});
