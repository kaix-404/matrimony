/**
 * Payments: order creation, webhook processing, and the only path to an unlock.
 *
 * Spec sections 14, 15, 18, 27 and 40. The rules that shape this file:
 *
 *   * Section 14 — the app must never be trusted to declare a payment
 *     successful. There is no endpoint that grants an unlock. `handleWebhook`
 *     is the sole writer of `ContactUnlock`, and it does so only after
 *     verifying the gateway's signature and matching its amount against a
 *     snapshot the server took before the charge.
 *   * Section 36 — once a `Payment` row exists its amount columns are
 *     authoritative. The gateway's number is compared, never substituted, so a
 *     price change between order and payment cannot change what is owed.
 *   * Section 40 — webhooks are idempotent. Two independent mechanisms enforce
 *     it, because either alone leaves a hole: a unique event key stops a
 *     replayed delivery being processed twice, and `ContactUnlock.paymentId`
 *     stops a *different* event that resolves to the same payment from creating
 *     a second unlock.
 *   * Section 15 — the disclosure window is computed from server time, with
 *     both endpoints derived from one instant.
 *
 * Deliberately absent: refunds (section 27 is display-only), partial refunds,
 * and the admin manual-unlock path, which creates an `AdminGrantAudit` rather
 * than a Payment.
 */

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Prisma, PrismaClient } from '../prisma/prisma-client';
import { ClockService } from '../common/clock/clock.service';
import { VisibilityPreferenceService } from '../discovery/visibility-preference.service';
import {
  ACCOUNT_SETUP_FEE,
  CURRENCY,
  GST_PERCENT,
  NOTIFICATION_EVENTS,
  UNLOCK_WINDOW_HOURS,
  computeUnlockWindow,
  isUnlockActive,
  money,
  quotePayment,
  remainingMs,
  toDecimal,
  type PaymentOrderResponse,
  type PaymentStatusResponse,
  type PaymentWebhookAck,
  type PricingQuote,
  type UnlockPrice,
  type VerifyPlayPurchaseRequest,
} from '@matrimony/shared';
import { NotificationsService } from '../notifications/notifications.service';
import {
  GATEWAY_EVENTS,
  PaymentGateway,
  rupeesToMinor,
  type GatewayPayment,
} from './payment.gateway';
import { asPlayBilling, type PlayBillingPaymentGateway } from './billing-provider';
import {
  PLAY_PURCHASE_STATE,
  PLAY_PURCHASE_TYPE,
  PlayPurchaseRejected,
  type PlayPurchase,
} from './play.purchases';

type Tx = Prisma.TransactionClient;

/**
 * What a settled payment handed over, for the section-42 notification.
 *
 * Only set when the transaction actually granted something: a payment captured
 * against a profile that vanished grants nothing (GAP-1), and congratulating the
 * buyer on it would be worse than silence.
 */
type Granted = { kind: 'SETUP_FEE' } | { kind: 'UNLOCK'; profileId: string; unlockExpiresAt: Date };

/**
 * Failure codes recorded on the Payment. Stable strings: section 18
 * reconciliation is done by reading these, so they are part of the contract
 * rather than log text.
 */
const FAILURE = {
  amountMismatch: 'AMOUNT_MISMATCH',
  // A capture in another currency is a different fact: the two amounts were
  // never compared, so recording it as an amount mismatch said something the
  // check had not established.
  currencyMismatch: 'CURRENCY_MISMATCH',
  targetUnavailable: 'TARGET_UNAVAILABLE',
  gatewayError: 'GATEWAY_ERROR',
} as const;

/**
 * The event type recorded for a Play settlement.
 *
 * Play sends no webhook, so this row is the audit record rather than a delivery:
 * it stores Google's own object beside the payment, and its unique event key is
 * what stops one purchase being applied twice.
 */
const PLAY_PURCHASE_EVENT = 'play.purchase';

/** What an ineligible caller is told, per user status. */
const BLOCKED_PURCHASERS: Record<string, string> = {
  PENDING_CATEGORY: 'Complete your profile before making a payment.',
  PENDING_VERIFICATION: 'Your identity verification has not completed yet.',
  AWAITING_SETUP_FEE: 'Pay the one-time account setup fee first.',
  SUSPENDED: 'This account is suspended.',
  DELETED: 'This account is deleted.',
};

/** The columns needed to price or replay an order. */
type OrderRow = Prisma.PaymentGetPayload<Record<string, never>>;

/**
 * Bounds on the recovery sweep, chosen for the deployment this runs on.
 *
 * The service is on Render's free plan, where an instance that has been idle
 * for fifteen minutes is asleep and a request arriving at it waits for a cold
 * start that runs migrations first. A payment webhook sent into that window can
 * be retried by Razorpay until Razorpay gives up, so the gateway can hold a
 * capture this API never recorded. The sweep is the compensating read.
 *
 * `graceMs` keeps it off orders the webhook may still be delivering;
 * `lookbackMs` is bounded because a member checks out over hours, not weeks, and
 * anything older is a support question rather than a sweep's business; `batch`
 * keeps one sweep to a handful of vendor calls instead of an unbounded fan-out.
 */
const RECONCILE = {
  graceMs: 2 * 60_000,
  lookbackMs: 7 * 24 * 60 * 60_000,
  batch: 25,
} as const;

/** What one sweep did, so the caller can put a single line in the log. */
export interface PaymentReconcileSummary {
  /** Orders that were due for a check. */
  checked: number;
  /** Orders the gateway had captured, now settled here. */
  settled: number;
  /** Orders the gateway has not captured; the member never paid. */
  unpaid: number;
  /** Orders the vendor could not be asked about, or that failed the amount check. */
  failed: number;
}

/**
 * What one pass over recorded-but-unprocessed webhooks did.
 *
 * Separate from `PaymentReconcileSummary` because this pass asks no vendor
 * anything: it reads rows this API already stored and never finished.
 */
export interface RecordedReconcileSummary {
  /** Deliveries this pass attempted. */
  checked: number;
  /** Deliveries applied now, and marked processed. */
  replayed: number;
  /**
   * Deliveries in the window that the live handler already failed, and which are
   * never retried: the payload was rejected on its merits. Counted outside the
   * batch so a pile of them still shows up in the sweep line.
   */
  skipped: number;
  /** Attempts that failed this pass and will be made again on the next sweep. */
  failed: number;
}

/**
 * The provider's account of a capture, from a webhook or a reconciliation read.
 *
 * One shape for both so the settlement path is literally the same code: a
 * capture recovered by the sweep and a capture announced by Razorpay go through
 * the same amount check, the same guarded transition and the same notification.
 */
interface CaptureEvidence {
  orderId: string;
  amountMinor?: number;
  currency?: string;
  method?: string;
  gatewayPaymentId?: string;
  /**
   * Who settled it, when the row's default is not the answer.
   *
   * Set by Play, whose purchases never came through an order here; left absent
   * by the Razorpay paths, which keep whatever the row was recorded with.
   */
  provider?: 'RAZORPAY' | 'PLAY';
  /**
   * Why the amount was not compared with the snapshot, when it was not.
   *
   * Set only by the Play path, and only for a price that cannot be compared:
   * Play charges a buyer outside India in their own currency, and a promo code
   * leaves Play reporting zero for a purchase that is otherwise complete. The
   * evidence for the entitlement there is the product id, which is what binds a
   * Play token to the product it was bought from.
   */
  amountUncheckedReason?: string;
  /** Where this came from, for the log line when it settles. */
  source: string;
}

/** A webhook reduced to the fields this service acts on. */
interface ParsedWebhook {
  eventId: string;
  eventType: string;
  payload: Prisma.InputJsonValue;
  orderId?: string;
  amountMinor?: number;
  currency?: string;
  method?: string;
  gatewayPaymentId?: string;
  failureCode?: string;
  failureReason?: string;
}

@Injectable()
export class PaymentsService {
  private readonly logger = new Logger(PaymentsService.name);

  constructor(
    private readonly prisma: PrismaClient,
    private readonly clock: ClockService,
    private readonly gateway: PaymentGateway,
    private readonly preferences: VisibilityPreferenceService,
    private readonly notifications: NotificationsService,
  ) {}

  // -------------------------------------------------------------------------
  // Order creation
  // -------------------------------------------------------------------------

  /**
   * Price and open a gateway order for one profile's contact.
   *
   * The amount is derived here and never read from the request.
   *
   * Idempotency is checked *first*, ahead of every eligibility rule below. This
   * is the ordering the retry case forces: a client retries precisely when it is
   * unsure whether its first attempt landed, and that is exactly when the world
   * has moved on — the webhook may have marked the profile sold, the target may
   * have paused visibility, the profile may have been deleted. Re-checking
   * eligibility first would answer the retry with a 404 or 409 and leave the
   * caller with no way to discover the order it already has. Replaying the
   * caller's own order discloses nothing new: the price came from the same
   * server-side quote both times, and the caller passed the key itself.
   */
  async createUnlockOrder(
    userId: string,
    profileId: string,
    idempotencyKey?: string,
  ): Promise<PaymentOrderResponse> {
    const replay = await this.findByIdempotencyKey(idempotencyKey, userId, 'UNLOCK', profileId);
    if (replay) return this.replayOrder(replay);

    const buyer = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { status: true },
    });
    if (!buyer) throw new NotFoundException('User not found');
    this.assertCanPurchase(buyer.status);

    const profile = await this.prisma.profile.findUnique({
      where: { id: profileId },
      select: {
        id: true,
        firstName: true,
        status: true,
        visibility: true,
        deletedAt: true,
        user: { select: { id: true, networthCategory: true } },
      },
    });

    // One message for "absent", "not visible", "paused" and "yourself". Any
    // distinct message here confirms that a profile id exists to someone
    // outside the visibility scope it was checked against.
    if (
      !profile ||
      profile.user.id === userId ||
      profile.status !== 'APPROVED' ||
      profile.visibility !== 'ACTIVE' ||
      profile.deletedAt !== null
    ) {
      throw new NotFoundException('Profile not found');
    }

    // Section 12: buying is a read of the target's card, so it is gated by
    // exactly the same two-way scope the feed uses. An unlock for a profile you
    // cannot see would be a paid no-op and an existence oracle.
    if (!(await this.preferences.isDiscoverableBy(userId, profile.user.id))) {
      throw new NotFoundException('Profile not found');
    }

    const quote = await this.quoteForCategory(profile.user.networthCategory);
    this.assertPlayProduct('UNLOCK', profile.user.networthCategory);

    const payment = await this.prisma.payment.create({
      data: {
        userId,
        purpose: 'UNLOCK',
        category: profile.user.networthCategory,
        targetProfileId: profile.id,
        baseAmount: quote.baseAmount,
        gstRate: quote.gstRate,
        gstAmount: quote.gstAmount,
        totalAmount: quote.totalAmount,
        currency: quote.currency,
        pricingConfigId: quote.pricingConfigId,
        status: 'CREATED',
        idempotencyKey: idempotencyKey ?? null,
      },
      select: { id: true, createdAt: true },
    });

    const gatewayOrder = await this.attachGatewayOrder(payment.id, quote.totalAmount, {
      purpose: 'UNLOCK',
      profile_id: profile.id,
    });

    return {
      payment_id: payment.id,
      purpose: 'UNLOCK',
      gateway: this.orderProvider(),
      gateway_order_id: gatewayOrder.gatewayOrderId,
      ...this.checkoutTarget('UNLOCK', profile.user.networthCategory),
      amount: priceOf(quote),
      profile: { profile_id: profile.id, first_name: profile.firstName },
      unlock_window_hours: UNLOCK_WINDOW_HOURS,
      created_at: payment.createdAt.toISOString(),
    };
  }

  /**
   * The one-time ₹15 + GST account setup fee (client decision D9).
   *
   * Flat rather than band-priced, so it quotes from `ACCOUNT_SETUP_FEE` and
   * never touches `pricing_config`. D9 makes it the last step before a user may
   * browse or be browsed, which is why it is only offered to a user who has
   * passed verification and is waiting on precisely this.
   *
   * Idempotency is checked before the paid-up and status guards for the same
   * reason as in `createUnlockOrder`, and here it matters more: the successful
   * path *itself* sets `setupFeePaidAt`, so a retry arriving after the webhook
   * would hit the guard below and be told the fee was already paid — losing the
   * order the caller needs in order to check on it.
   */
  async createSetupFeeOrder(
    userId: string,
    idempotencyKey?: string,
  ): Promise<PaymentOrderResponse> {
    const replay = await this.findByIdempotencyKey(idempotencyKey, userId, 'SETUP_FEE');
    if (replay) return this.replayOrder(replay);

    const buyer = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { status: true, setupFeePaidAt: true },
    });
    if (!buyer) throw new NotFoundException('User not found');

    if (buyer.setupFeePaidAt !== null) {
      throw new ConflictException('The setup fee has already been paid.');
    }
    if (buyer.status !== 'AWAITING_SETUP_FEE') {
      // A user still choosing a category or awaiting verification has not
      // reached the step this fee belongs to (D9), so charging them would take
      // money for a state they cannot yet leave.
      throw new ConflictException(
        BLOCKED_PURCHASERS[buyer.status] ?? 'This account cannot pay the setup fee yet.',
      );
    }

    const quote = quotePayment(ACCOUNT_SETUP_FEE, GST_PERCENT);
    this.assertPlayProduct('SETUP_FEE', null);

    const payment = await this.prisma.payment.create({
      data: {
        userId,
        purpose: 'SETUP_FEE',
        baseAmount: quote.baseAmount,
        gstRate: quote.gstRate,
        gstAmount: quote.gstAmount,
        totalAmount: quote.totalAmount,
        currency: quote.currency,
        status: 'CREATED',
        idempotencyKey: idempotencyKey ?? null,
      },
      select: { id: true, createdAt: true },
    });

    const gatewayOrder = await this.attachGatewayOrder(payment.id, quote.totalAmount, {
      purpose: 'SETUP_FEE',
    });

    return {
      payment_id: payment.id,
      purpose: 'SETUP_FEE',
      gateway: this.orderProvider(),
      gateway_order_id: gatewayOrder.gatewayOrderId,
      ...this.checkoutTarget('SETUP_FEE', null),
      amount: priceOf(quote),
      created_at: payment.createdAt.toISOString(),
    };
  }

  // -------------------------------------------------------------------------
  // Webhook — the only path that grants an unlock
  // -------------------------------------------------------------------------

  /**
   * Order of operations is deliberate: verify the signature against the raw
   * body, claim the event, re-verify the amount against the server's snapshot,
   * and only then write.
   */
  async handleWebhook(rawBody: string, signature: string | undefined): Promise<PaymentWebhookAck> {
    if (!this.gateway.verifyWebhookSignature(rawBody, signature)) {
      // No WebhookEvent row: an unverifiable caller may not write anything,
      // including a log row keyed by an id they chose.
      throw new BadRequestException('Invalid webhook signature');
    }

    let body: unknown;
    try {
      body = JSON.parse(rawBody);
    } catch {
      throw new BadRequestException('Webhook body is not valid JSON');
    }

    const event = this.parseWebhook(body);
    if (await this.alreadyHandled(event)) {
      return { received: true, event_id: event.eventId, duplicate: true };
    }

    let paymentId: string | undefined;
    try {
      paymentId = (await this.applyEvent(event)).paymentId;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await this.prisma.webhookEvent.update({
        where: { eventId: event.eventId },
        data: { processingError: message },
      });
      // Rethrown so the gateway sees a non-2xx and retries. Leaving
      // processedAt null is what marks the event retryable.
      throw error;
    }

    await this.prisma.webhookEvent.update({
      where: { eventId: event.eventId },
      data: { processedAt: this.clock.now(), paymentId: paymentId ?? null },
    });

    return { received: true, event_id: event.eventId, duplicate: false };
  }

  // -------------------------------------------------------------------------
  // Reconciliation — the webhook that never arrived
  // -------------------------------------------------------------------------

  /**
   * Asks Razorpay which of our outstanding orders it has captured.
   *
   * Runs at boot and on an interval, because the failure it repairs happens
   * while nothing else is running: the instance sleeps, the member pays, the
   * webhook lands on a service that is still migrating, and Razorpay stops
   * retrying before the API answers. Nothing on this side records the capture,
   * so the member is charged and the unlock never appears — the one failure in
   * this module that takes money without giving anything back.
   *
   * Deliberately one-directional. A capture the gateway holds is settled; a
   * failure it holds is *not* written as FAILED, because a member may still
   * retry a failed attempt against the same order, and marking the order failed
   * here would make the later capture — which this method would then refuse, as
   * the row is no longer PENDING — worse than leaving it pending. A row the
   * gateway says is captured but which is already terminal is logged for a human
   * rather than rewritten: a settlement that has been reversed, refunded or
   * ruled a mismatch is a reconciliation decision, not a background sweep's.
   */
  async reconcilePending(): Promise<PaymentReconcileSummary> {
    const summary: PaymentReconcileSummary = { checked: 0, settled: 0, unpaid: 0, failed: 0 };

    // Without credentials there is nothing to ask. Checked before the query so a
    // deployment with payments switched off — and every test that boots the
    // module graph — does no work at all.
    if (!this.gateway.configured) return summary;

    // Play has no order-payments read: a purchase is proven by its token, and
    // an order nobody paid for is the member's own to retry or abandon. Returning
    // early keeps the interval from logging one error per open Play order.
    if (this.gateway.provider === 'PLAY') return summary;

    const now = this.clock.now();
    const candidates = await this.prisma.payment.findMany({
      where: {
        status: { in: ['CREATED', 'PENDING'] },
        gatewayOrderId: { not: null },
        createdAt: {
          gte: new Date(now.getTime() - RECONCILE.lookbackMs),
          lte: new Date(now.getTime() - RECONCILE.graceMs),
        },
      },
      orderBy: { createdAt: 'asc' },
      take: RECONCILE.batch,
    });
    summary.checked = candidates.length;

    for (const payment of candidates) {
      const orderId = payment.gatewayOrderId;
      if (!orderId) continue;

      let attempts: GatewayPayment[];
      try {
        attempts = await this.gateway.fetchOrderPayments(orderId);
      } catch (error) {
        summary.failed += 1;
        const message = error instanceof Error ? error.message : String(error);
        this.logger.error(`[reconcile] could not read order ${orderId}: ${message}`);
        continue;
      }

      const captured = attempts.find((attempt) => attempt.status === 'captured');
      if (!captured) {
        summary.unpaid += 1;
        continue;
      }

      // The sweep only queries CREATED/PENDING rows, so this is the unreachable
      // branch of a race with a webhook that settled the row during the vendor
      // call. Alerting rather than acting keeps the log honest about it.
      if (payment.status !== 'CREATED' && payment.status !== 'PENDING') {
        this.logger.warn(
          `[reconcile] order ${orderId} is captured at Razorpay but payment ${payment.id} is ${payment.status}; needs a human decision.`,
        );
        summary.failed += 1;
        continue;
      }

      const result = await this.confirmCapture({
        orderId,
        amountMinor: captured.amountMinor,
        currency: captured.currency,
        method: captured.method,
        gatewayPaymentId: captured.gatewayPaymentId,
        source: 'reconciliation',
      });

      if (!result.settled) {
        // `confirmCapture` has already recorded why (amount mismatch, or a
        // status it could not move) and logged it at error level.
        summary.failed += 1;
        continue;
      }

      summary.settled += 1;
      await this.recordReconciledEvent(result.paymentId ?? payment.id, captured);
      this.logger.log(
        `[reconcile] payment ${payment.id} settled from Razorpay order ${orderId}: ` +
          `captured ${captured.amountMinor} ${captured.currency}, no webhook had been recorded.`,
      );
    }

    if (summary.checked > 0) {
      this.logger.log(
        `[reconcile] payments: ${summary.checked} due, ${summary.settled} settled, ` +
          `${summary.unpaid} unpaid, ${summary.failed} errors.`,
      );
    }

    return summary;
  }

  /**
   * Replay deliveries that were recorded and then lost.
   *
   * `handleWebhook` writes the `WebhookEvent` row *before* it settles anything,
   * precisely so a crash in between leaves a retryable record rather than a
   * forgotten charge. Until now the only thing that retried it was Razorpay
   * redelivering the event — which is exactly what does not happen when the
   * instance was asleep long enough for Razorpay to give up. The row is still
   * here, with the verified payload, so this pass applies it again through the
   * same `applyEvent` the live webhook uses. No vendor call is involved, which is
   * also why this half of the recovery keeps working against a provider that is
   * refusing this host's IPs.
   *
   * Two bounds. The row must be older than the grace window, so a delivery that
   * is being processed right now is never raced, and inside the seven-day
   * lookback, because a settlement that old is a support question.
   *
   * A row is left alone for exactly one reason: the live handler already ran it
   * and recorded a `processingError`. That verdict belongs to the payload rather
   * than to this pass, so it is permanent — and those rows are excluded by the
   * query instead of filtered out of the batch, because a pile of them would
   * otherwise fill every batch and starve the rows that can still recover.
   *
   * Everything else is retried, including a delivery whose *replay* failed. A
   * replay failure is usually transient — a deadlock, a dropped connection, a
   * statement timeout — so treating it as a verdict would park a real capture
   * for good, which is the same loss this pass exists to repair. The attempt is
   * recorded on the row (see `recordReplayFailure`) so a delivery that fails
   * every sweep is visible, and the seven-day lookback is what eventually stops
   * it being tried.
   *
   * Idempotent by construction: replaying a capture whose payment is already
   * settled claims nothing (the status guard in `confirmCapture` returns early),
   * and replaying one that is not settles it exactly as the webhook would have.
   */
  async replayRecordedWebhooks(): Promise<RecordedReconcileSummary> {
    const summary: RecordedReconcileSummary = { checked: 0, replayed: 0, skipped: 0, failed: 0 };

    // A delivery is only ever recorded after its signature verified, so a
    // deployment with no webhook secret has no rows: skip the query entirely.
    if (!this.gateway.webhookConfigured) return summary;

    // Only Razorpay deliveries are recorded here as unprocessed work. A Play
    // settlement is written already processed, so the query below would find
    // nothing and this sweep has no job in a Play build.
    if (this.gateway.provider !== 'RAZORPAY') return summary;

    const now = this.clock.now();
    const window = {
      gte: new Date(now.getTime() - RECONCILE.lookbackMs),
      lte: new Date(now.getTime() - RECONCILE.graceMs),
    };

    // Counted rather than fetched: rows the live handler rejected are a fact
    // worth reporting but never work, and counting them here keeps them from
    // taking slots in the batch below.
    summary.skipped = await this.prisma.webhookEvent.count({
      where: {
        provider: 'RAZORPAY',
        processedAt: null,
        processingError: { not: null },
        createdAt: window,
      },
    });

    const rows = await this.prisma.webhookEvent.findMany({
      where: {
        provider: 'RAZORPAY',
        processedAt: null,
        // The live handler's verdict is the only thing that parks a row.
        processingError: null,
        createdAt: window,
      },
      orderBy: { createdAt: 'asc' },
      take: RECONCILE.batch,
    });
    summary.checked = rows.length;

    for (const row of rows) {
      let event: ParsedWebhook;
      try {
        // The same reduction the live handler performs, on the stored payload.
        // It re-derives the event key from the body, so a row whose payload no
        // longer parses is a contract change rather than lost data.
        event = this.parseWebhook(row.payload);
      } catch (error) {
        await this.recordReplayFailure(row.eventId, error, 'could not be parsed again');
        summary.failed += 1;
        continue;
      }

      try {
        const { paymentId } = await this.applyEvent(event);
        await this.prisma.webhookEvent.update({
          where: { eventId: row.eventId },
          data: {
            processedAt: this.clock.now(),
            paymentId: paymentId ?? row.paymentId ?? null,
          },
        });
        summary.replayed += 1;
        this.logger.log(
          `[reconcile] replayed recorded webhook ${row.eventId}` +
            (paymentId ? ` for payment ${paymentId}` : '') +
            '; the delivery never reached a running API.',
        );
      } catch (error) {
        await this.recordReplayFailure(row.eventId, error, 'could not be applied on replay');
        summary.failed += 1;
      }
    }

    if (summary.checked > 0 || summary.skipped > 0) {
      this.logger.log(
        `[reconcile] recorded events: ${summary.checked} unprocessed, ${summary.replayed} replayed, ` +
          `${summary.skipped} need a human, ${summary.failed} errors.`,
      );
    }

    return summary;
  }

  /**
   * Record why a replay did not apply a delivery — without parking it.
   *
   * Deliberately not `processingError`. That column is the live handler's verdict
   * and the only thing that makes the sweep leave a row alone, so writing a
   * replay's failure there would turn one deadlock into a delivery that is never
   * tried again. These fields keep the reason and the count — `replayAttempts`
   * rising sweep after sweep is how a genuinely broken payload becomes visible —
   * while leaving the row eligible, which is what makes the next sweep a retry
   * rather than the first sweep a verdict.
   */
  private async recordReplayFailure(
    eventId: string,
    error: unknown,
    context: string,
  ): Promise<void> {
    const message = error instanceof Error ? error.message : String(error);
    try {
      await this.prisma.webhookEvent.update({
        where: { eventId },
        data: {
          replayAttempts: { increment: 1 },
          replayError: message,
          lastReplayAttemptAt: this.clock.now(),
        },
      });
    } catch {
      // The row is unprocessed either way, and failing the sweep over a log
      // field would hide the error it is trying to report.
    }
    this.logger.error(
      `[reconcile] recorded webhook ${eventId} ${context}: ${message}; will retry on the next sweep.`,
    );
  }

  // -------------------------------------------------------------------------
  // Status
  // -------------------------------------------------------------------------

  /**
   * Reconciliation for one of the caller's own payments (section 27).
   *
   * Scoped by `userId` in the query rather than fetched-then-compared, so
   * another user's payment row is never loaded at all.
   */
  async getStatus(userId: string, paymentId: string): Promise<PaymentStatusResponse> {
    const payment = await this.prisma.payment.findFirst({
      where: { id: paymentId, userId },
      include: { unlock: true },
    });
    if (!payment) throw new NotFoundException('Payment not found');

    const now = this.clock.now();
    const amount: UnlockPrice = {
      base_amount: money(payment.baseAmount),
      // gstRate is stored to 4 places (0.1800) and money() rounds to 2, so this
      // one field is read at its own scale instead of through the helper.
      gst_rate: toDecimal(payment.gstRate).toFixed(4),
      gst_amount: money(payment.gstAmount),
      total_amount: money(payment.totalAmount),
      currency: CURRENCY,
    };

    return {
      payment_id: payment.id,
      purpose: payment.purpose,
      status: payment.status,
      amount,
      unlock: payment.unlock
        ? {
            unlocked_at: payment.unlock.unlockedAt.toISOString(),
            unlock_expires_at: payment.unlock.unlockExpiresAt.toISOString(),
            remaining_ms: remainingMs(payment.unlock.unlockExpiresAt, now),
            // Derived from server time rather than echoed from the row: an
            // unlock still marked ACTIVE whose window has closed is reported as
            // EXPIRED. The persisted status is the scheduler's verdict and is
            // only trusted when it is already a non-ACTIVE state.
            status: isUnlockActive(payment.unlock.unlockExpiresAt, now, payment.unlock.status)
              ? 'ACTIVE'
              : payment.unlock.status === 'ACTIVE'
                ? 'EXPIRED'
                : payment.unlock.status,
          }
        : undefined,
      created_at: payment.createdAt.toISOString(),
      paid_at: payment.paidAt?.toISOString() ?? null,
    };
  }

  // -------------------------------------------------------------------------
  // Play Billing — the purchase token
  // -------------------------------------------------------------------------

  /**
   * Settle a Google Play purchase from its token.
   *
   * The analogue of `handleWebhook`, and the only Play-side entry point: Google
   * does not call us, so the app does, and the token it presents is read back
   * from the Play Developer API before anything is granted. What follows is the
   * settlement a captured Razorpay payment goes through — `confirmCapture`
   * compares the amount with the snapshot taken before the charge, moves the row
   * exactly once, and creates the unlock or activates the account — because a
   * verified Play purchase and a verified capture are the same event seen
   * through different providers.
   *
   * A purchase that is already settled answers with its status rather than an
   * error, and acknowledges again if Play says it is unacknowledged: a retry
   * after a dropped response is exactly the case where the entitlement is
   * already there and the acknowledgement may not be.
   */
  async verifyPlayPurchase(
    userId: string,
    request: VerifyPlayPurchaseRequest,
  ): Promise<PaymentStatusResponse> {
    const play = asPlayBilling(this.gateway);
    if (!play) {
      // 404 rather than 400: this route does not exist in a build that sells
      // another way, and a 400 would advertise a checkout it cannot take.
      throw new NotFoundException('Play Billing is not the checkout provider in this build');
    }

    const payment = await this.prisma.payment.findFirst({
      where: { id: request.payment_id, userId },
    });
    if (!payment) throw new NotFoundException('Payment not found');

    // The product is the server's to name, and comparing it here is what makes
    // the price check mean anything: a token for a different product is a
    // purchase of something else.
    const productId = play.productIdFor(payment.purpose, payment.category);
    if (productId === '') {
      throw new ServiceUnavailableException(
        'No Play Billing product is configured for this purchase.',
      );
    }
    if (request.product_id !== productId) {
      throw new BadRequestException('That product does not match this payment.');
    }

    // One purchase settles one payment. Checked before the vendor call so a
    // token already spent elsewhere is refused without asking Google about it,
    // and before the write so the unique index is a backstop rather than the
    // first line of defence.
    const claimedBy = await this.prisma.payment.findFirst({
      where: { gatewayPaymentId: request.purchase_token },
      select: { id: true },
    });
    if (claimedBy && claimedBy.id !== payment.id) {
      throw new ConflictException('This purchase has already been applied to another payment.');
    }

    let purchase: PlayPurchase;
    try {
      purchase = await play.verifyPurchase(productId, request.purchase_token);
    } catch (error) {
      if (error instanceof PlayPurchaseRejected) {
        // Google's refusal, not ours and not a retry: the token is not a
        // purchase of this product.
        throw new BadRequestException('Play does not recognise that purchase.');
      }
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(`Play purchase read failed for payment ${payment.id}: ${message}`);
      throw new ServiceUnavailableException('Play could not confirm the purchase. Try again.');
    }

    if (purchase.purchaseState !== PLAY_PURCHASE_STATE.purchased) {
      throw new ConflictException('Play has not completed this purchase.');
    }

    if (payment.status === 'SUCCESS') {
      if (payment.gatewayPaymentId !== request.purchase_token) {
        throw new ConflictException('This payment was settled by a different purchase.');
      }
      await this.acknowledgePlay(play, productId, request.purchase_token, payment.id);
      return this.getStatus(userId, payment.id);
    }

    if (payment.status !== 'CREATED' && payment.status !== 'PENDING') {
      throw new ConflictException('This payment is closed and cannot be settled.');
    }
    if (!payment.gatewayOrderId) {
      // `createOrder` always fills this in for a Play order, so a row without one
      // is a Razorpay attempt from another build, or an order that never opened.
      throw new ConflictException('This payment has no order to settle.');
    }

    // The price Play reports is compared only when it is the same currency the
    // order was priced in: a buyer outside India is charged in their own
    // currency, and a promo code leaves the price at zero. Neither is evidence
    // of a different price, and refusing them left a completed purchase
    // unacknowledged, which Play refunds after three days.
    const snapshotCurrency = payment.currency.trim().toUpperCase();
    const billedCurrency = purchase.currency.trim().toUpperCase();
    const amountUncheckedReason =
      billedCurrency !== '' && billedCurrency !== snapshotCurrency
        ? `Play billed the product in ${billedCurrency}, so its price is the local ` +
          `price rather than comparable with the ${snapshotCurrency} snapshot`
        : purchase.purchaseType === PLAY_PURCHASE_TYPE.promo
          ? 'the purchase was completed with a promo code, so Play reports no price'
          : undefined;

    const result = await this.confirmCapture({
      orderId: payment.gatewayOrderId,
      // Only ever compared, never written into the total (section 36).
      amountMinor: amountUncheckedReason === undefined ? purchase.amountMinor : undefined,
      currency: purchase.currency,
      method: 'play_billing',
      gatewayPaymentId: request.purchase_token,
      provider: 'PLAY',
      ...(amountUncheckedReason === undefined ? {} : { amountUncheckedReason }),
      source: `play purchase ${purchase.orderId ?? 'unnamed'}`,
    });

    if (!result.settled) {
      // Two very different outcomes land here: an amount that did not match the
      // snapshot — where the row is FAILED and, deliberately, left
      // unacknowledged so Play refunds it — and losing a race to a concurrent
      // verification of the same token, which is a success the caller should see
      // as one.
      const settled = await this.prisma.payment.findUnique({
        where: { id: payment.id },
        select: { status: true, gatewayPaymentId: true },
      });
      if (settled?.status === 'SUCCESS' && settled.gatewayPaymentId === request.purchase_token) {
        await this.acknowledgePlay(play, productId, request.purchase_token, payment.id);
        return this.getStatus(userId, payment.id);
      }
      this.logger.error(
        `Play purchase for payment ${payment.id} did not match the order; nothing was granted.`,
      );
      throw new ConflictException('Play confirmed the purchase, but it did not match this order.');
    }

    await this.recordPlayPurchase(payment.id, purchase);
    await this.acknowledgePlay(play, productId, request.purchase_token, payment.id);
    return this.getStatus(userId, payment.id);
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  /**
   * Record a Play settlement in the table a delivery lands in.
   *
   * Play sends no webhook, so without this a Play payment would be the only
   * settled money in the system with no provider-side object stored beside it.
   * The unique event key is also a second guard on the token: one purchase
   * cannot be recorded twice even if two requests race.
   */
  private async recordPlayPurchase(paymentId: string, purchase: PlayPurchase): Promise<void> {
    const key = purchase.orderId ?? purchase.purchaseToken;
    try {
      await this.prisma.webhookEvent.create({
        data: {
          provider: 'PLAY',
          eventId: `${PLAY_PURCHASE_EVENT}:${key}`,
          eventType: PLAY_PURCHASE_EVENT,
          payload: purchase.raw as Prisma.InputJsonValue,
          paymentId,
          processedAt: this.clock.now(),
        },
      });
    } catch (error) {
      // A unique violation means this purchase is already recorded, which is the
      // outcome this call wants; anything else is a gap in the audit trail.
      if (isUniqueViolation(error)) return;
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`Could not record the Play purchase for ${paymentId}: ${message}`);
    }
  }

  /**
   * Acknowledge, without letting Play's answer undo a committed entitlement.
   *
   * The unlock or activation is already written, so a failure here is a log line
   * rather than an error the member sees. It is not harmless, though: Play
   * refunds an unacknowledged purchase after three days, which is why this line
   * is worth grepping, and why a retry of the same token acknowledges again.
   */
  private async acknowledgePlay(
    play: PlayBillingPaymentGateway,
    productId: string,
    purchaseToken: string,
    paymentId: string,
  ): Promise<void> {
    try {
      await play.acknowledgePurchase(productId, purchaseToken);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(
        `Could not acknowledge Play purchase for payment ${paymentId}: ${message}. ` +
          'Play refunds an unacknowledged purchase after three days.',
      );
    }
  }

  /**
   * The provider a sellable order is recorded as.
   *
   * `NONE` never reaches a response: its gateway throws from `createOrder`, which
   * is what turns the attempt into a recorded failure rather than an order.
   */
  private orderProvider(): 'RAZORPAY' | 'PLAY' {
    return this.gateway.provider === 'PLAY' ? 'PLAY' : 'RAZORPAY';
  }

  /**
   * Whichever half of the order contract this provider's checkout needs.
   *
   * Razorpay opens its sheet with a publishable key; Play opens Google's with a
   * product id. One response carries exactly one of them, so an app cannot read
   * a key that belongs to another build.
   */
  private checkoutTarget(
    purpose: OrderRow['purpose'],
    category: string | null,
  ): { key_id: string } | { product_id: string } {
    const play = asPlayBilling(this.gateway);
    if (!play) return { key_id: this.gateway.publishableKeyId() };

    const productId = play.productIdFor(purpose, category);
    if (productId === '') {
      throw new ServiceUnavailableException(
        'No Play Billing product is configured for this purchase.',
      );
    }
    return { product_id: productId };
  }

  /**
   * Refuse before a Payment row exists when this build has no Play product for
   * the purchase.
   *
   * Checked ahead of the insert because the alternative is an order the app
   * cannot pay for: Play would have no product to buy, so the row would sit
   * PENDING until it aged out of the sweep.
   */
  private assertPlayProduct(purpose: OrderRow['purpose'], category: string | null): void {
    const play = asPlayBilling(this.gateway);
    if (!play) return;
    if (play.productIdFor(purpose, category) === '') {
      throw new ServiceUnavailableException(
        'No Play Billing product is configured for this purchase.',
      );
    }
  }

  private assertCanPurchase(status: string): void {
    if (status === 'ACTIVE') return;
    if (status === 'AWAITING_SETUP_FEE') {
      throw new ConflictException(BLOCKED_PURCHASERS[status]);
    }
    if (status === 'PENDING_CATEGORY' || status === 'PENDING_VERIFICATION') {
      throw new ForbiddenException(BLOCKED_PURCHASERS[status]);
    }
    throw new ForbiddenException(
      BLOCKED_PURCHASERS[status] ?? 'This account cannot make payments.',
    );
  }

  /**
   * The currently active price for a band.
   *
   * `effectiveTo IS NULL` marks the open row, so a price change closes the old
   * row and opens a new one; an order created before the switch keeps quoting
   * from the row it snapshotted (section 29).
   */
  private async quoteForCategory(
    category: string,
  ): Promise<PricingQuote & { pricingConfigId: string | null }> {
    const row = await this.prisma.pricingConfig.findFirst({
      where: { category, effectiveTo: null },
      orderBy: { effectiveFrom: 'desc' },
      select: { id: true, baseAmount: true, gstRate: true },
    });
    if (!row) {
      // An admin has not opened a price for this band. Failing closed is the
      // point: a hard-coded fallback would charge a price nobody approved.
      throw new ServiceUnavailableException('No active price is configured for this category.');
    }

    // gstRate is stored as a fraction and quotePayment takes a percent, so it is
    // converted here rather than in the shared helper — every other caller has
    // a percent.
    return {
      ...quotePayment(row.baseAmount, toDecimal(row.gstRate).mul(100)),
      pricingConfigId: row.id,
    };
  }

  /**
   * Find an order this caller already opened under this key.
   *
   * Scoped by `userId` as well as the key, and that is the point of the
   * `findFirst`. `idempotencyKey` is globally unique, so a bare
   * `findUnique({ idempotencyKey })` would hand one user's order to whoever sent
   * the colliding key — returning another account's payment id, gateway order id
   * and amount to a caller who merely guessed a string. Keys are generated, not
   * secrets, so treating them as unguessable is the wrong assumption to build on.
   *
   * A key reused for a *different* purchase is rejected rather than replayed.
   * Replaying the setup-fee order from the unlock endpoint (or one target's order
   * for another target) would answer the wrong question with a plausible-looking
   * 200.
   */
  private async findByIdempotencyKey(
    key: string | undefined,
    userId: string,
    purpose: OrderRow['purpose'],
    targetProfileId?: string,
  ): Promise<OrderRow | null> {
    if (!key) return null;

    const existing = await this.prisma.payment.findFirst({
      where: { idempotencyKey: key, userId },
    });
    if (!existing) return null;

    if (
      existing.purpose !== purpose ||
      (existing.targetProfileId ?? null) !== (targetProfileId ?? null)
    ) {
      throw new ConflictException('This idempotency key was already used for a different payment.');
    }

    return existing;
  }

  /**
   * Return the order a previous request already created.
   *
   * Section 18 asks for idempotent payment initiation; without this, a client
   * retrying after a timeout would open a second real order and be charged
   * twice.
   */
  private async replayOrder(existing: OrderRow): Promise<PaymentOrderResponse> {
    if (existing.gatewayOrderId === null) {
      // The row exists but the gateway call never completed. The key is unique,
      // so it cannot be reused: the attempt is closed out and the caller must
      // present a fresh key.
      await this.prisma.payment.update({
        where: { id: existing.id },
        data: {
          status: 'FAILED',
          failureCode: FAILURE.gatewayError,
          failureReason: 'The gateway did not return an order for this idempotency key.',
        },
      });
      throw new ConflictException(
        'A previous payment attempt with this idempotency key did not complete. Retry with a new key.',
      );
    }

    return {
      payment_id: existing.id,
      purpose: existing.purpose,
      gateway: this.orderProvider(),
      gateway_order_id: existing.gatewayOrderId,
      ...this.checkoutTarget(existing.purpose, existing.category),
      amount: {
        base_amount: money(existing.baseAmount),
        gst_rate: toDecimal(existing.gstRate).toFixed(4),
        gst_amount: money(existing.gstAmount),
        total_amount: money(existing.totalAmount),
        currency: CURRENCY,
      },
      // Present on a replayed unlock order too: the app is about to show the
      // target it is paying for, and dropping it would make a retried order look
      // like a different purchase.
      profile: await this.replayTarget(existing),
      unlock_window_hours: existing.purpose === 'UNLOCK' ? UNLOCK_WINDOW_HOURS : undefined,
      created_at: existing.createdAt.toISOString(),
    };
  }

  /**
   * The target preview for a replayed unlock order.
   *
   * Re-read rather than cached, and *omitted entirely* when the profile is gone.
   *
   * An earlier version echoed `first_name: ''` to avoid touching the profile.
   * That is not an option: `PaymentOrderSchema.profile.first_name` has `min(1)`,
   * so every retry of an unlock order returned a payload that failed its own
   * contract — a client validating responses would reject the replay while
   * accepting the original.
   *
   * Omission is the correct outcome rather than a fallback name. A target that no
   * longer exists is the GAP-1 case the webhook already handles by recording
   * `TARGET_UNAVAILABLE`, and `profile` is optional in the contract for exactly
   * that reason: an order must be able to outlive its target and still replay
   * cleanly. Inventing a name would tell the buyer they are paying for someone
   * who no longer has a profile.
   */
  private async replayTarget(existing: OrderRow): Promise<PaymentOrderResponse['profile']> {
    if (existing.purpose !== 'UNLOCK' || !existing.targetProfileId) return undefined;

    const target = await this.prisma.profile.findUnique({
      where: { id: existing.targetProfileId },
      select: { id: true, firstName: true },
    });

    return target ? { profile_id: target.id, first_name: target.firstName } : undefined;
  }

  /**
   * Call the gateway and record its order id.
   *
   * The Payment row is written *before* the gateway call so the amount snapshot
   * is captured even if the gateway is unreachable. A row with no
   * `gatewayOrderId` is a visible, reconcilable failure, whereas a gateway order
   * with no local row is money taken with nothing to reconcile against.
   */
  private async attachGatewayOrder(
    paymentId: string,
    totalAmount: string,
    notes: Record<string, string>,
  ): Promise<{ gatewayOrderId: string }> {
    try {
      const order = await this.gateway.createOrder({
        amountMinor: rupeesToMinor(totalAmount),
        currency: CURRENCY,
        receipt: paymentId,
        notes,
      });

      await this.prisma.payment.update({
        where: { id: paymentId },
        data: { gatewayOrderId: order.gatewayOrderId, status: 'PENDING' },
      });
      return { gatewayOrderId: order.gatewayOrderId };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(`Gateway order creation failed for ${paymentId}: ${message}`);
      await this.prisma.payment.update({
        where: { id: paymentId },
        data: { status: 'FAILED', failureCode: FAILURE.gatewayError, failureReason: message },
      });
      throw new ServiceUnavailableException(
        'The payment gateway is unavailable. Try again shortly.',
      );
    }
  }

  /**
   * Has this exact event already been processed?
   *
   * The event key is derived in `parseWebhook`; the unique index on `eventId`
   * is what actually prevents a concurrent double-insert, and the status guard
   * inside `applyEvent` covers the rest.
   */
  private async alreadyHandled(event: ParsedWebhook): Promise<boolean> {
    const existing = await this.prisma.webhookEvent.findUnique({
      where: { eventId: event.eventId },
      select: { processedAt: true },
    });
    if (existing?.processedAt) return true;

    if (!existing) {
      try {
        await this.prisma.webhookEvent.create({
          data: {
            provider: 'RAZORPAY',
            eventId: event.eventId,
            eventType: event.eventType,
            payload: event.payload,
          },
        });
      } catch (error) {
        // Another delivery inserted the same event first. Its runner owns the
        // work; this one continues and is stopped by the status guard.
        if (!isUniqueViolation(error)) throw error;
      }
    }
    return false;
  }

  /**
   * Reduce the delivery to the fields this service acts on.
   *
   * Razorpay sends no per-delivery identifier: every capture of every payment
   * arrives with `event: "payment.captured"`. Using that as the idempotency key
   * would collapse the whole system onto one event, so the key is composed with
   * the entity id — which *is* stable across Razorpay's retries, because a retry
   * re-delivers the same payment object.
   */
  private parseWebhook(body: unknown): ParsedWebhook {
    const record = asRecord(body);
    const eventType = typeof record.event === 'string' ? record.event : '';
    const entity = asRecord(asRecord(record.payload).entity);
    const entityId = typeof entity.id === 'string' ? entity.id : '';

    if (eventType === '' || entityId === '') {
      // Without both there is no way to make a stable idempotency key, so the
      // delivery cannot be safely processed at all.
      throw new BadRequestException('Webhook is missing an event type or entity id');
    }

    const isOrderPaid = eventType === GATEWAY_EVENTS.orderPaid;
    const orderId = isOrderPaid
      ? entityId
      : typeof entity.order_id === 'string'
        ? entity.order_id
        : undefined;

    // `payment.captured` reports what was actually taken; `order.paid` reports
    // what the order was settled for. Both are compared to the snapshot, because
    // either alone can be the only delivery the gateway sends.
    const rawAmount = isOrderPaid
      ? entity.amount_paid
      : eventType === GATEWAY_EVENTS.captured
        ? entity.amount_received
        : undefined;

    return {
      eventId: `${eventType}:${entityId}`,
      eventType,
      payload: body as Prisma.InputJsonValue,
      orderId,
      amountMinor: toMinor(rawAmount),
      currency: typeof entity.currency === 'string' ? entity.currency : undefined,
      method: typeof entity.method === 'string' ? entity.method : undefined,
      gatewayPaymentId: isOrderPaid ? undefined : entityId,
      failureCode: typeof entity.error_code === 'string' ? entity.error_code : undefined,
      failureReason:
        typeof entity.error_description === 'string' ? entity.error_description : undefined,
    };
  }

  private async applyEvent(event: ParsedWebhook): Promise<{ paymentId?: string }> {
    if (
      event.eventType === GATEWAY_EVENTS.captured ||
      event.eventType === GATEWAY_EVENTS.orderPaid
    ) {
      return this.grant(event);
    }
    if (event.eventType === GATEWAY_EVENTS.failed) {
      return this.markFailed(event);
    }
    // Anything else is recorded and acknowledged. A provider adding an event
    // type must not become an outage or an endless retry loop.
    this.logger.log(`Ignoring unhandled gateway event ${event.eventType}`);
    return {};
  }

  /**
   * The webhook's entry into settlement. Thin on purpose: the effect lives in
   * `confirmCapture`, which the reconciliation sweep also calls, so there is one
   * transition rather than two that must agree.
   */
  private async grant(event: ParsedWebhook): Promise<{ paymentId?: string }> {
    const { paymentId } = await this.confirmCapture({
      orderId: event.orderId ?? '',
      amountMinor: event.amountMinor,
      currency: event.currency,
      method: event.method,
      gatewayPaymentId: event.gatewayPaymentId,
      source: `webhook ${event.eventId}`,
    });
    return { paymentId };
  }

  /**
   * Confirm a captured payment and grant what it bought.
   *
   * Returns an unsettled result — rather than throwing — when the capture is
   * definitively ungrantable (no matching local payment, or an amount that does
   * not match the snapshot). Retrying either cannot change the answer, and a
   * gateway that is retried until it gives up will eventually disable the
   * webhook.
   *
   * Shared by the webhook and by `reconcilePending`, so a capture recovered from
   * the gateway is subject to exactly the same signature-independent checks as
   * one Razorpay announced: the amount against the snapshot, the guarded
   * transition, the unlock or activation, and the notification.
   */
  private async confirmCapture(
    evidence: CaptureEvidence,
  ): Promise<{ paymentId?: string; settled: boolean }> {
    const payment = evidence.orderId
      ? await this.prisma.payment.findUnique({ where: { gatewayOrderId: evidence.orderId } })
      : null;

    if (!payment) {
      this.logger.warn(
        `No local payment for gateway order ${evidence.orderId || 'unknown'}; nothing granted.`,
      );
      return { settled: false };
    }

    // Section 40: the amount must be verified against server-side order data.
    // The gateway's number is only ever compared, never written into the total.
    //
    // Two Play prices are not comparable and are named by the evidence instead
    // of being turned into a refusal: a buyer outside India is charged in their
    // own currency, and a promo code leaves Play reporting zero against a
    // completed purchase of the product.
    if (evidence.amountUncheckedReason !== undefined) {
      this.logger.log(
        `Payment ${payment.id} settles without an amount comparison: ${evidence.amountUncheckedReason}.`,
      );
    } else {
      const expectedMinor = rupeesToMinor(payment.totalAmount);
      const snapshotCurrency = payment.currency.trim().toUpperCase();
      const reportedCurrency = (evidence.currency ?? '').trim().toUpperCase();

      // A capture in another currency is its own failure rather than an amount
      // mismatch: no two amounts were compared here, and the row should say
      // what actually happened.
      if (reportedCurrency !== '' && reportedCurrency !== snapshotCurrency) {
        await this.prisma.payment.update({
          where: { id: payment.id },
          data: {
            status: 'FAILED',
            failureCode: FAILURE.currencyMismatch,
            failureReason:
              `Gateway took ${evidence.amountMinor ?? 'an unstated amount'} ${reportedCurrency}; ` +
              `server snapshot is ${expectedMinor} ${snapshotCurrency}.`,
          },
        });
        this.logger.error(
          `Currency mismatch on payment ${payment.id} (${reportedCurrency} against ` +
            `${snapshotCurrency}); no unlock granted.`,
        );
        return { paymentId: payment.id, settled: false };
      }

      if (evidence.amountMinor === undefined || evidence.amountMinor !== expectedMinor) {
        await this.prisma.payment.update({
          where: { id: payment.id },
          data: {
            status: 'FAILED',
            failureCode: FAILURE.amountMismatch,
            failureReason:
              `Gateway reported ${evidence.amountMinor ?? 'no amount'} ` +
              `${reportedCurrency !== '' ? reportedCurrency : snapshotCurrency}; ` +
              `server snapshot is ${expectedMinor} ${snapshotCurrency}.`,
          },
        });
        this.logger.error(`Amount mismatch on payment ${payment.id}; no unlock granted.`);
        return { paymentId: payment.id, settled: false };
      }
    }

    const now = this.clock.now();

    // What this delivery actually granted, if anything. Recorded inside the
    // transaction so that a repeat event — which claims nothing and returns
    // early — cannot notify the member twice about one payment.
    let granted: Granted | null = null;
    let settled = false;

    await this.prisma.$transaction(async (tx) => {
      // The transition is guarded rather than the insert. Two distinct event
      // keys can resolve to one payment (a capture and an order-paid for the
      // same order), and whichever loses the race finds count 0 and does
      // nothing — which is what makes ContactUnlock.paymentId unique a
      // backstop rather than the first line of defence.
      const claimed = await tx.payment.updateMany({
        where: { id: payment.id, status: { in: ['CREATED', 'PENDING'] } },
        data: {
          status: 'SUCCESS',
          paidAt: now,
          amountVerifiedAt: now,
          gatewayPaymentId: evidence.gatewayPaymentId ?? null,
          gatewayMethod: evidence.method ?? null,
          ...(evidence.provider ? { provider: evidence.provider } : {}),
        },
      });
      if (claimed.count === 0) {
        this.logger.warn(
          `Payment ${payment.id} was already settled; ignoring repeat event from ${evidence.source}.`,
        );
        return;
      }
      settled = true;

      if (payment.purpose === 'SETUP_FEE') {
        if (await this.activateAccount(tx, payment, now)) {
          granted = { kind: 'SETUP_FEE' };
        }
      } else {
        const unlockExpiresAt = await this.createUnlock(tx, payment, now);
        if (unlockExpiresAt) {
          granted = {
            kind: 'UNLOCK',
            profileId: payment.targetProfileId ?? '',
            unlockExpiresAt,
          };
        }
      }
    });

    if (granted) {
      await this.notifyGranted(payment, granted);
    }

    return { paymentId: payment.id, settled };
  }

  /**
   * Record a recovery in the same table the webhook writes.
   *
   * The event key is the one Razorpay's own delivery would have carried
   * (`payment.captured:<payment id>`), which makes the two paths meet: if the
   * webhook finally arrives, `alreadyHandled` sees a processed row and answers
   * `duplicate` instead of settling the same money a second time.
   *
   * Best effort. The money is already settled and the unlock already committed;
   * failing to write the audit row is a gap in the record, not a reason to undo
   * any of it or to fail the sweep.
   */
  private async recordReconciledEvent(paymentId: string, captured: GatewayPayment): Promise<void> {
    try {
      await this.prisma.webhookEvent.create({
        data: {
          provider: 'RAZORPAY',
          eventId: `${GATEWAY_EVENTS.captured}:${captured.gatewayPaymentId}`,
          eventType: GATEWAY_EVENTS.captured,
          payload: captured.raw as Prisma.InputJsonValue,
          paymentId,
          processedAt: this.clock.now(),
        },
      });
    } catch (error) {
      // A unique violation means the real webhook won the race, which is the
      // best possible outcome here; anything else is worth a line in the log.
      if (isUniqueViolation(error)) return;
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`[reconcile] could not record the recovered event: ${message}`);
    }
  }

  /**
   * Section 42: tell the member that what they paid for arrived.
   *
   * Sent as a `PUSH` row rather than an in-app one for the same reason the expiry
   * reminder is: `PUSH` is both delivered by the dispatch sweeper and listed in
   * the in-app feed, so one row covers a member with a device and a member
   * reading the app on the web.
   *
   * Best-effort by design. The money is already settled and the unlock or the
   * activation is already committed; a notification that cannot be written is a
   * missing courtesy, and throwing here would make the gateway retry a webhook
   * whose work is finished.
   */
  private async notifyGranted(payment: OrderRow, granted: Granted): Promise<void> {
    try {
      if (granted.kind === 'SETUP_FEE') {
        await this.notifications.create({
          userId: payment.userId,
          event: NOTIFICATION_EVENTS.SETUP_FEE_PAID,
          channel: 'PUSH',
          title: 'Your profile is active',
          body: 'We have received your setup fee. Your profile can now appear in discovery.',
          payload: { payment_id: payment.id },
        });
        return;
      }

      await this.notifications.create({
        userId: payment.userId,
        event: NOTIFICATION_EVENTS.PAYMENT_SUCCESSFUL,
        channel: 'PUSH',
        title: 'Payment successful',
        body: 'Your unlock is active. Open the profile to see the contact details.',
        payload: {
          payment_id: payment.id,
          profile_id: granted.profileId,
          unlock_expires_at: granted.unlockExpiresAt.toISOString(),
        },
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(`Could not record a notification for payment ${payment.id}: ${message}`);
    }
  }

  /**
   * A failed payment is terminal for that order but not for the user: they may
   * start a new order. Marking it FAILED rather than deleting it is what section
   * 18's reconciliation reads.
   */
  private async markFailed(event: ParsedWebhook): Promise<{ paymentId?: string }> {
    if (!event.orderId) return {};

    const payment = await this.prisma.payment.findUnique({
      where: { gatewayOrderId: event.orderId },
    });
    if (!payment) return {};

    await this.prisma.payment.updateMany({
      where: { id: payment.id, status: { in: ['CREATED', 'PENDING'] } },
      data: {
        status: 'FAILED',
        failureCode: event.failureCode ?? FAILURE.gatewayError,
        failureReason: event.failureReason ?? 'The gateway reported a failed payment.',
      },
    });
    return { paymentId: payment.id };
  }

  /**
   * D9: paying the setup fee is what makes an account active.
   *
   * Guarded on the current status so a payment captured against an account that
   * was suspended or deleted in the meantime cannot silently reactivate it. The
   * money stays recorded on the Payment either way; the refund decision belongs
   * to section 18 reconciliation, not to a webhook.
   */
  private async activateAccount(tx: Tx, payment: OrderRow, now: Date): Promise<boolean> {
    const activated = await tx.user.updateMany({
      where: { id: payment.userId, status: 'AWAITING_SETUP_FEE' },
      data: {
        setupFeePaidAt: now,
        setupFeePaymentId: payment.id,
        status: 'ACTIVE',
        statusChangedAt: now,
      },
    });
    if (activated.count === 0) {
      this.logger.warn(
        `Setup fee paid for user ${payment.userId}, who is no longer AWAITING_SETUP_FEE; account state left alone.`,
      );
    }
    return activated.count > 0;
  }

  /**
   * The 24-hour disclosure window, from server time only (section 15).
   *
   * GAP-1 is unresolved in docs/decisions: a profile deleted or paused between
   * order and capture means the buyer pays and receives nothing. The payment is
   * left SUCCESS because the gateway did take the money — misreporting it would
   * corrupt reconciliation — and no unlock is created, because a ContactUnlock
   * row is a promise of contact access that cannot be kept. The reason is
   * recorded on the Payment for whoever handles the refund.
   */
  private async createUnlock(tx: Tx, payment: OrderRow, now: Date): Promise<Date | null> {
    const target = payment.targetProfileId
      ? await tx.profile.findUnique({
          where: { id: payment.targetProfileId },
          select: { id: true, status: true, visibility: true, deletedAt: true },
        })
      : null;

    if (
      !target ||
      target.status !== 'APPROVED' ||
      target.visibility !== 'ACTIVE' ||
      target.deletedAt !== null
    ) {
      await tx.payment.update({
        where: { id: payment.id },
        data: {
          failureCode: FAILURE.targetUnavailable,
          failureReason:
            'The profile was deleted, paused or withdrawn between order and payment. No contact was disclosed.',
        },
      });
      this.logger.error(
        `Payment ${payment.id} captured but its target profile is unavailable (GAP-1).`,
      );
      return null;
    }

    const { unlockedAt, unlockExpiresAt } = computeUnlockWindow(now);
    await tx.contactUnlock.create({
      data: {
        userId: payment.userId,
        profileId: target.id,
        paymentId: payment.id,
        unlockedAt,
        unlockExpiresAt,
        status: 'ACTIVE',
      },
    });

    return unlockExpiresAt;
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

/**
 * `quotePayment` speaks camelCase and the wire contract speaks snake_case.
 *
 * The mapping lives here rather than being written out at each call site so the
 * price returned in an order, a replay and a status read cannot drift apart from
 * each other or from the shape the app validates against.
 */
function priceOf(quote: {
  baseAmount: string;
  gstRate: string;
  gstAmount: string;
  totalAmount: string;
  currency: string;
}): UnlockPrice {
  return {
    base_amount: quote.baseAmount,
    gst_rate: quote.gstRate,
    gst_amount: quote.gstAmount,
    total_amount: quote.totalAmount,
    currency: quote.currency as UnlockPrice['currency'],
  };
}

/**
 * The gateway's amount, as a whole number of minor units.
 *
 * Undefined rather than NaN when absent or unusable: the caller compares against
 * a snapshot, and a missing amount must fail that comparison rather than
 * silently coerce to zero.
 */
function toMinor(value: unknown): number | undefined {
  const n =
    typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : Number.NaN;
  return Number.isSafeInteger(n) && n >= 0 ? n : undefined;
}

/**
 * Section 40's uniqueness signal. Identified by code rather than by class so the
 * check survives the Prisma driver adapter, which does not always construct the
 * same error class across versions.
 */
function isUniqueViolation(error: unknown): boolean {
  const prismaError = error as Prisma.PrismaClientKnownRequestError;
  return prismaError.code === 'P2002';
}
