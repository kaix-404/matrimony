import type { PaymentOrderResponse } from '@matrimony/shared';

/**
 * The checkout screen's params for one order.
 *
 * Which half travels depends on the provider — a Play order carries a product id
 * and no publishable key, a Razorpay order the reverse — and that choice belongs
 * in one place. A screen that built the params itself could hand checkout the
 * wrong pair, which reads as "checkout is broken" rather than "this build sells
 * through the other provider".
 *
 * `amount_minor` is the price the server quoted, converted for display only.
 * Nothing in the payment path trusts it: Play charges the product's own price and
 * the server compares that against the snapshot it took.
 */
export function checkoutParams(order: PaymentOrderResponse): Record<string, string> {
  const params: Record<string, string> = {
    payment_id: order.payment_id,
    order_id: order.gateway_order_id,
    amount_minor: String(Math.round(Number(order.amount.total_amount) * 100)),
    purpose: order.purpose,
  };

  if (order.product_id) params.product_id = order.product_id;
  if (order.key_id) params.key_id = order.key_id;

  return params;
}
