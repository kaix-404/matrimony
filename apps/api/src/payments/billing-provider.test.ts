import { Logger } from '@nestjs/common';
import {
  createPaymentGateway,
  DisabledPaymentGateway,
  PlayBillingPaymentGateway,
} from './billing-provider';
import { RazorpayPaymentGateway } from './payment.gateway';

/**
 * The checkout port is the thing that stops the Play submission waiting on a
 * commercial decision, so what is tested here is the selection itself: the
 * default keeps today's provider, each other setting produces a build that
 * refuses to charge instead of one that cannot boot, and nothing about the
 * Razorpay path changes.
 *
 * The logger is silenced because the NONE and PLAY branches log a warning by
 * design; a passing suite should not print them.
 */
const quiet = { warn: jest.fn(), error: jest.fn(), log: jest.fn() } as unknown as Logger;

const RAZORPAY_ENV = {
  BILLING_PROVIDER: 'RAZORPAY' as const,
  RAZORPAY_KEY_ID: 'rzp_test_key',
  RAZORPAY_KEY_SECRET: 'secret',
  RAZORPAY_WEBHOOK_SECRET: 'whsec',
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

  it('builds the Play provider for PLAY', () => {
    const gateway = createPaymentGateway({ ...RAZORPAY_ENV, BILLING_PROVIDER: 'PLAY' }, quiet);

    expect(gateway).toBeInstanceOf(PlayBillingPaymentGateway);
    expect(gateway.provider).toBe('PLAY');
    expect(gateway.configured).toBe(false);
    expect(gateway.disabledReason).toContain('verification is not implemented');
  });

  it('never reports Razorpay credentials as usable in a build that does not sell', () => {
    // The keys are present in both cases; the provider, not the credentials,
    // decides that nothing can be charged.
    for (const provider of ['NONE', 'PLAY'] as const) {
      const gateway = createPaymentGateway({ ...RAZORPAY_ENV, BILLING_PROVIDER: provider }, quiet);
      expect(gateway.configured).toBe(false);
      expect(gateway.webhookConfigured).toBe(false);
      expect(gateway.publishableKeyId()).toBe('');
    }
  });
});

describe('providers that do not sell', () => {
  const disabled = [
    ['NONE', new DisabledPaymentGateway()],
    ['PLAY', new PlayBillingPaymentGateway()],
  ] as const;

  it.each(disabled)('%s refuses to create an order', async (_name, gateway) => {
    await expect(gateway.createOrder(ORDER)).rejects.toThrow();
  });

  it.each(disabled)('%s refuses to read order payments', async (_name, gateway) => {
    await expect(gateway.fetchOrderPayments('order_1')).rejects.toThrow();
  });

  it.each(disabled)('%s rejects every webhook signature', (_name, gateway) => {
    // Any signature is refused, including one that would be valid for Razorpay:
    // the secret belongs to a provider this build is not running.
    expect(gateway.verifyWebhookSignature('{"event":"payment.captured"}', 'deadbeef')).toBe(false);
    expect(gateway.verifyWebhookSignature('{"event":"payment.captured"}', undefined)).toBe(false);
  });
});
