/**
 * Payment contracts — spec sections 14, 15, 18, 27 and 40.
 *
 * Two boundaries live here, and both exist because of section 14: "the mobile
 * app must never be trusted to declare a payment successful." The app may ask
 * for an order and may display one, but the only path to an unlock is a
 * gateway webhook that the server has verified. Nothing in these contracts
 * accepts an amount, a payment id, or a success flag from the client, so a
 * tampered app cannot talk its way into a ContactUnlock.
 *
 * Amounts are strings in rupees with exactly two decimals, never numbers.
 * `UnlockPriceSchema` is reused from the profile contract so the price shown
 * before payment and the price snapshotted on the order are the same type and
 * cannot drift apart in shape.
 */

import { z } from 'zod';
import { UnlockPriceSchema } from './profile.js';

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------

/**
 * Unlock the contact behind one profile.
 *
 * The only field is the target. The amount is never accepted: it is derived
 * server-side from the target's net-worth category and the active
 * `pricing_config` row, so a client cannot name its own price.
 */
export const CreateUnlockOrderSchema = z
  .object({
    profile_id: z.string().min(1),
  })
  .strict();

export type CreateUnlockOrderRequest = z.infer<typeof CreateUnlockOrderSchema>;

/**
 * Prove a Google Play purchase (`BILLING_PROVIDER=PLAY`).
 *
 * The token is the only evidence there is of a Play payment, and it is a string
 * the app sends, so nothing is granted here: the server reads the token back
 * from the Play Developer API and settles against that answer. `product_id` is
 * checked against the one this build configured for the payment, which is what
 * stops a token for the cheapest band being presented for the dearest.
 */
export const VerifyPlayPurchaseSchema = z
  .object({
    payment_id: z.string().min(1),
    product_id: z.string().min(1),
    purchase_token: z.string().min(1).max(4096),
  })
  .strict();

export type VerifyPlayPurchaseRequest = z.infer<typeof VerifyPlayPurchaseSchema>;

// ---------------------------------------------------------------------------
// Responses
// ---------------------------------------------------------------------------

export const PAYMENT_PURPOSES = ['UNLOCK', 'SETUP_FEE'] as const;

/** The providers a sellable order can name. `NONE` never opens one. */
export const PAYMENT_GATEWAYS = ['RAZORPAY', 'PLAY'] as const;

/**
 * Everything the app needs to start the purchase, and nothing that would let it
 * skip it.
 *
 * `gateway_order_id` is the provider's identifier, not ours. For Razorpay the app
 * hands it back to open the payment sheet; for Play it is the local reference the
 * purchase settles against. Neither grants access — the server decides that from
 * a verified capture or a verified purchase token, never from this response.
 *
 * `key_id` and `product_id` are alternatives rather than companions: Razorpay
 * needs its publishable key to open the sheet, Play needs the product id to put
 * in Google's. A build sends exactly the one its provider uses.
 */
export const PaymentOrderSchema = z
  .object({
    payment_id: z.string().min(1),
    purpose: z.enum(PAYMENT_PURPOSES),
    gateway: z.enum(PAYMENT_GATEWAYS),
    gateway_order_id: z.string().min(1),
    /**
     * The gateway's publishable key. It is safe to hand to a client — it
     * identifies the merchant and cannot sign or capture anything, unlike the
     * secret half — and Razorpay checkout cannot be opened without it. Serving it
     * on the order (rather than baking it into the app) keeps one source of truth
     * and lets a key rotation take effect without an app release.
     */
    key_id: z.string().min(1).optional(),
    /**
     * The Play product to buy, for a Play build. Server-chosen: a client naming
     * its own product could pay one band's price for another band's contact.
     */
    product_id: z.string().min(1).optional(),
    amount: UnlockPriceSchema,
    /** Present on unlock orders only: which profile was bought. */
    profile: z
      .object({
        profile_id: z.string().min(1),
        // Section 13: the surname is hidden until payment, so an order
        // response — which is rendered before payment — must not carry it.
        first_name: z.string().min(1),
      })
      .strict()
      .optional(),
    /** Section 15: the disclosure window, so the app can show a countdown. */
    unlock_window_hours: z.number().int().positive().optional(),
    created_at: z.string().min(1),
  })
  .strict();

export type PaymentOrderResponse = z.infer<typeof PaymentOrderSchema>;

/**
 * Acknowledgement for a gateway webhook.
 *
 * Deliberately says nothing about whether an unlock was granted. Razorpay
 * retries anything that is not a 2xx, so this response is on the hot path of
 * delivery: leaking the outcome would let an unauthenticated caller use the
 * endpoint to probe which payments exist. `duplicate` is returned because the
 * gateway's own retry logic is the only legitimate consumer of it.
 */
export const PaymentWebhookAckSchema = z
  .object({
    received: z.literal(true),
    event_id: z.string().min(1),
    duplicate: z.boolean(),
  })
  .strict();

export type PaymentWebhookAck = z.infer<typeof PaymentWebhookAckSchema>;

/**
 * Reconcile one of the caller's own payments.
 *
 * Section 27 requires the app to be able to show payment status, and the
 * userId filter is what keeps that from becoming a way to read anyone's
 * payment history.
 */
export const PaymentStatusSchema = z
  .object({
    payment_id: z.string().min(1),
    purpose: z.enum(PAYMENT_PURPOSES),
    status: z.enum([
      'CREATED',
      'PENDING',
      'SUCCESS',
      'FAILED',
      'CANCELLED',
      'REFUND_PENDING',
      'REFUNDED',
      'PARTIALLY_REFUNDED',
    ]),
    amount: UnlockPriceSchema,
    /** Server-side unlock state, never a client timer (section 15). */
    unlock: z
      .object({
        unlocked_at: z.string().min(1),
        unlock_expires_at: z.string().min(1),
        remaining_ms: z.number().int().nonnegative(),
        status: z.enum(['ACTIVE', 'EXPIRED', 'REVOKED']),
      })
      .strict()
      .optional(),
    created_at: z.string().min(1),
    paid_at: z.string().min(1).nullable(),
  })
  .strict();

export type PaymentStatusResponse = z.infer<typeof PaymentStatusSchema>;

// ---------------------------------------------------------------------------
// Unlocks held by the caller
// ---------------------------------------------------------------------------

/**
 * One unlock, as the buyer sees it.
 *
 * `display_name` is null once the window has closed. A list endpoint that kept
 * rendering names would re-disclose, on every page load, exactly the fields
 * section 13 withholds until payment — the one thing an expired unlock must not
 * do is keep paying out.
 */
export const UnlockSummarySchema = z
  .object({
    profile_id: z.string().min(1),
    display_name: z.string().nullable(),
    status: z.enum(['ACTIVE', 'EXPIRED', 'REVOKED']),
    unlocked_at: z.string().min(1),
    unlock_expires_at: z.string().min(1),
    remaining_ms: z.number().int().nonnegative(),
  })
  .strict();

export type UnlockSummary = z.infer<typeof UnlockSummarySchema>;

export const UnlockListResponseSchema = z
  .object({
    items: z.array(UnlockSummarySchema),
  })
  .strict();

export type UnlockListResponse = z.infer<typeof UnlockListResponseSchema>;
