import { checkoutParams } from './checkout-params';
import type { PaymentOrderResponse } from '@matrimony/shared';

/**
 * Which half of the order a checkout screen is handed.
 *
 * The failure this prevents is quiet: a Play order sent with an empty Razorpay
 * key opens a checkout that cannot charge, and a Razorpay order sent as a Play
 * purchase asks Google for a product that does not exist. Both look like "the
 * payment provider is down" rather than "the wrong field was read".
 */
const AMOUNT = {
  base_amount: '15.00',
  gst_rate: '0.1800',
  gst_amount: '2.70',
  total_amount: '17.70',
  currency: 'INR' as const,
};

function order(overrides: Partial<PaymentOrderResponse>): PaymentOrderResponse {
  return {
    payment_id: 'pay_1',
    purpose: 'SETUP_FEE',
    gateway: 'RAZORPAY',
    gateway_order_id: 'order_1',
    amount: AMOUNT,
    created_at: '2026-12-02T10:00:00.000Z',
    ...overrides,
  } as PaymentOrderResponse;
}

describe('checkoutParams', () => {
  it('hands a Razorpay order its publishable key and amount', () => {
    const params = checkoutParams(order({ key_id: 'rzp_test_key' }));

    expect(params).toEqual({
      payment_id: 'pay_1',
      order_id: 'order_1',
      amount_minor: '1770',
      purpose: 'SETUP_FEE',
      key_id: 'rzp_test_key',
    });
    // A Play field must not travel with a Razorpay order.
    expect(params.product_id).toBeUndefined();
  });

  it('hands a Play order its product id', () => {
    const params = checkoutParams(
      order({ gateway: 'PLAY', gateway_order_id: 'play:pay_1', product_id: 'setup_fee' }),
    );

    expect(params.product_id).toBe('setup_fee');
    // No key: checkout must not try to open a Razorpay sheet with an empty one.
    expect(params.key_id).toBeUndefined();
    expect(params.order_id).toBe('play:pay_1');
  });

  it('sends the amount in paise', () => {
    // 17.70 rupees is 1770 paise; a decimal here would be an undercharge.
    expect(checkoutParams(order({ key_id: 'k' })).amount_minor).toBe('1770');
  });
});
