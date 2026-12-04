/**
 * Payments service tests.
 *
 * These are the tests that matter most in the codebase, because the rules being
 * checked are the ones whose failure is invisible: an overcharge, a forged
 * capture, or a duplicated unlock all leave a perfectly plausible row behind.
 *
 * The fake database implements only the methods `PaymentsService` actually calls
 * and throws on anything else, so a query change that silently drops a
 * predicate fails here instead of passing against a double that ignores it.
 */

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import Decimal from 'decimal.js';
import { createHmac } from 'node:crypto';
import { PaymentsService } from './payments.service';
import {
  PaymentGateway,
  type CreateGatewayOrderInput,
  type GatewayOrder,
  type GatewayPayment,
} from './payment.gateway';
import { playOrderReference } from './billing-provider';
import { PlayPurchaseRejected, type PlayPurchase } from './play.purchases';
import { FrozenClock } from '../common/clock/clock.service';
import { VisibilityPreferenceService } from '../discovery/visibility-preference.service';
import { NotificationsService } from '../notifications/notifications.service';
import { NOTIFICATION_EVENTS, PaymentOrderSchema, UNLOCK_WINDOW_HOURS } from '@matrimony/shared';

const WEBHOOK_SECRET = 'whsec_unit_test_secret';

type SeedUser = {
  id: string;
  status: string;
  setupFeePaidAt: Date | null;
  networthCategory: string;
};

type SeedProfile = {
  id: string;
  userId: string;
  firstName: string;
  status: string;
  visibility: string;
  deletedAt: Date | null;
};

type PaymentRow = {
  id: string;
  userId: string;
  purpose: 'UNLOCK' | 'SETUP_FEE';
  provider: string;
  category: string | null;
  targetProfileId: string | null;
  baseAmount: Decimal;
  gstRate: Decimal;
  gstAmount: Decimal;
  totalAmount: Decimal;
  currency: string;
  pricingConfigId: string | null;
  status: string;
  gatewayOrderId: string | null;
  gatewayPaymentId: string | null;
  gatewayMethod: string | null;
  amountVerifiedAt: Date | null;
  failureCode: string | null;
  failureReason: string | null;
  paidAt: Date | null;
  idempotencyKey: string | null;
  createdAt: Date;
  unlock?: UnlockRow | null;
};

type UnlockRow = {
  id: string;
  userId: string;
  profileId: string;
  paymentId: string;
  unlockedAt: Date;
  unlockExpiresAt: Date;
  status: 'ACTIVE' | 'EXPIRED' | 'REVOKED';
};

type WebhookRow = {
  provider: string;
  eventId: string;
  eventType: string;
  payload: unknown;
  processedAt: Date | null;
  paymentId: string | null;
  processingError: string | null;
  replayAttempts: number;
  replayError: string | null;
  lastReplayAttemptAt: Date | null;
  createdAt: Date;
};

/** The `WebhookEvent` predicates the recorded-delivery replay uses. */
type WebhookWhere = {
  provider?: string;
  processedAt?: null;
  processingError?: null | { not: null };
  createdAt?: { gte: Date; lte: Date };
};

/**
 * Applied rather than ignored, so a version of the replay that dropped the
 * provider, the grace window or the `processedAt` filter fails here instead of
 * passing against a double that answers every question with yes.
 */
function matchesWebhook(row: WebhookRow, where: WebhookWhere): boolean {
  if (where.provider && row.provider !== where.provider) return false;
  if (where.processedAt === null && row.processedAt !== null) return false;
  if (where.processingError === null && row.processingError !== null) return false;
  if (where.processingError && typeof where.processingError === 'object') {
    if (row.processingError === null) return false;
  }
  if (where.createdAt) {
    const at = row.createdAt.getTime();
    if (at < where.createdAt.gte.getTime() || at > where.createdAt.lte.getTime()) return false;
  }
  return true;
}

/** Mirrors the part of Prisma the service uses, in memory. */
class FakePrisma {
  users: SeedUser[] = [];
  profiles: SeedProfile[] = [];
  payments: PaymentRow[] = [];
  unlocks: UnlockRow[] = [];
  webhooks: WebhookRow[] = [];
  pricing: {
    id: string;
    category: string;
    baseAmount: Decimal;
    gstRate: Decimal;
    effectiveFrom: Date;
    effectiveTo: Date | null;
  }[] = [];
  private seq = 0;

  user = {
    findUnique: async ({ where }: { where: { id: string } }) =>
      this.users.find((u) => u.id === where.id) ?? null,
    updateMany: async ({
      where,
      data,
    }: {
      where: { id: string; status?: string };
      data: Record<string, unknown>;
    }) => {
      const row = this.users.find(
        (u) => u.id === where.id && (where.status === undefined || u.status === where.status),
      );
      if (!row) return { count: 0 };
      Object.assign(row, data);
      return { count: 1 };
    },
  };

  profile = {
    findUnique: async ({ where }: { where: { id: string } }) => {
      const p = this.profiles.find((x) => x.id === where.id);
      if (!p) return null;
      const owner = this.users.find((u) => u.id === p.userId);
      return {
        ...p,
        user: owner ? { id: owner.id, networthCategory: owner.networthCategory } : null,
      };
    },
  };

  pricingConfig = {
    findFirst: async ({ where }: { where: { category: string; effectiveTo: null } }) => {
      const open = this.pricing
        .filter((p) => p.category === where.category && p.effectiveTo === null)
        .sort((a, b) => b.effectiveFrom.getTime() - a.effectiveFrom.getTime());
      return open[0] ?? null;
    },
  };

  payment = {
    create: async ({ data }: { data: Record<string, unknown> }) => {
      if (data.idempotencyKey) {
        const clash = this.payments.find((p) => p.idempotencyKey === data.idempotencyKey);
        if (clash) throw new Error('P2002');
      }
      const row = {
        id: `pay_${++this.seq}`,
        gatewayOrderId: null,
        gatewayPaymentId: null,
        gatewayMethod: null,
        amountVerifiedAt: null,
        failureCode: null,
        failureReason: null,
        paidAt: null,
        provider: 'RAZORPAY',
        status: 'CREATED',
        createdAt: new Date('2026-10-04T10:00:00.000Z'),
        ...data,
      } as unknown as PaymentRow;
      // The service hands over money as a string (Prisma accepts either); the
      // driver would hand back a Decimal, so the fake does the same. Without
      // this the fake is more permissive than the database and hides any code
      // that assumes a Decimal method exists.
      for (const field of ['baseAmount', 'gstRate', 'gstAmount', 'totalAmount'] as const) {
        const value = row[field];
        if (typeof value === 'string') {
          (row as unknown as Record<string, unknown>)[field] = new Decimal(value);
        }
      }
      this.payments.push(row);
      return row;
    },
    findUnique: async ({ where }: { where: Record<string, unknown> }) => {
      if (typeof where.idempotencyKey === 'string') {
        return this.payments.find((p) => p.idempotencyKey === where.idempotencyKey) ?? null;
      }
      if (typeof where.gatewayOrderId === 'string') {
        return this.payments.find((p) => p.gatewayOrderId === where.gatewayOrderId) ?? null;
      }
      if (typeof where.id === 'string') {
        return this.payments.find((p) => p.id === where.id) ?? null;
      }
      return null;
    },
    findFirst: async ({ where }: { where: Record<string, unknown> }) => {
      // Both shapes the service uses: by id, and the idempotency lookup that is
      // scoped by user as well as key. A fake that matched the key alone would
      // not catch a regression that let one user's order replay for another.
      if (typeof where.gatewayPaymentId === 'string') {
        return (
          this.payments.find(
            (p) =>
              p.gatewayPaymentId === where.gatewayPaymentId &&
              (where.userId === undefined || p.userId === where.userId),
          ) ?? null
        );
      }
      if (typeof where.idempotencyKey === 'string') {
        return (
          this.payments.find(
            (p) =>
              p.idempotencyKey === where.idempotencyKey &&
              (where.userId === undefined || p.userId === where.userId),
          ) ?? null
        );
      }
      if (typeof where.id === 'string') {
        return (
          this.payments.find(
            (p) => p.id === where.id && (where.userId === undefined || p.userId === where.userId),
          ) ?? null
        );
      }
      return null;
    },
    update: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
      const row = this.payments.find((p) => p.id === where.id);
      if (!row) throw new Error(`no payment ${where.id}`);
      Object.assign(row, data);
      return row;
    },
    updateMany: async ({
      where,
      data,
    }: {
      where: { id: string; status?: { in: string[] } };
      data: Record<string, unknown>;
    }) => {
      const row = this.payments.find(
        (p) =>
          p.id === where.id && (where.status === undefined || where.status.in.includes(p.status)),
      );
      if (!row) return { count: 0 };
      Object.assign(row, data);
      return { count: 1 };
    },
    /**
     * The reconciliation query. Predicates are applied rather than ignored: a
     * version of `reconcilePending` that dropped the status filter would settle
     * already-settled payments here instead of passing on a permissive fake.
     */
    findMany: async ({
      where,
    }: {
      where: {
        status?: { in: string[] };
        gatewayOrderId?: { not: null };
        createdAt?: { gte: Date; lte: Date };
      };
    }) =>
      this.payments.filter((p) => {
        if (where.status && !where.status.in.includes(p.status)) return false;
        if (where.gatewayOrderId && p.gatewayOrderId === null) return false;
        if (where.createdAt) {
          const at = p.createdAt.getTime();
          if (at < where.createdAt.gte.getTime() || at > where.createdAt.lte.getTime())
            return false;
        }
        return true;
      }),
  };

  webhookEvent = {
    findUnique: async ({ where }: { where: { eventId: string } }) =>
      this.webhooks.find((w) => w.eventId === where.eventId) ?? null,
    create: async ({ data }: { data: Record<string, unknown> }) => {
      if (this.webhooks.some((w) => w.eventId === data.eventId)) throw new Error('P2002');
      const row = {
        provider: 'RAZORPAY',
        processedAt: null,
        paymentId: null,
        processingError: null,
        replayAttempts: 0,
        replayError: null,
        lastReplayAttemptAt: null,
        createdAt: new Date('2026-10-04T10:00:00.000Z'),
        ...data,
      } as unknown as WebhookRow;
      this.webhooks.push(row);
      return row;
    },
    /**
     * The recorded-but-unprocessed query, oldest first and bounded by `take` —
     * the batch bound matters, because the point of excluding the rows the live
     * handler failed is that they cannot fill it.
     */
    findMany: async ({
      where,
      take,
    }: {
      where: WebhookWhere;
      orderBy?: unknown;
      take?: number;
    }) => {
      const matched = this.webhooks
        .filter((w) => matchesWebhook(w, where))
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
      return take === undefined ? matched : matched.slice(0, take);
    },
    /** The `need a human` count: same predicates, no batch. */
    count: async ({ where }: { where: WebhookWhere }) =>
      this.webhooks.filter((w) => matchesWebhook(w, where)).length,
    update: async ({
      where,
      data,
    }: {
      where: { eventId: string };
      data: Record<string, unknown>;
    }) => {
      const row = this.webhooks.find((w) => w.eventId === where.eventId);
      if (!row) throw new Error(`no webhook ${where.eventId}`);
      // `replayAttempts` is written with Prisma's atomic increment; a fake that
      // assigned the object would leave the counter comparing an object to a
      // number and quietly pass.
      for (const [key, value] of Object.entries(data)) {
        const target = row as unknown as Record<string, unknown>;
        if (value && typeof value === 'object' && 'increment' in value) {
          target[key] =
            Number(target[key] ?? 0) + Number((value as { increment: number }).increment);
          continue;
        }
        target[key] = value;
      }
      return row;
    },
  };

  contactUnlock = {
    create: async ({ data }: { data: Omit<UnlockRow, 'id'> }) => {
      if (this.unlocks.some((u) => u.paymentId === data.paymentId))
        throw new Error('P2002 on paymentId');
      const row = { id: `unlock_${++this.seq}`, ...data };
      this.unlocks.push(row);
      const payment = this.payments.find((p) => p.id === data.paymentId);
      if (payment) payment.unlock = row;
      return row;
    },
  };

  $transaction = async <T>(fn: (tx: FakePrisma) => Promise<T>): Promise<T> => fn(this);
}

/** Records what the service asked the gateway for. */
class FakeGateway extends PaymentGateway {
  readonly provider = 'RAZORPAY' as const;
  readonly disabledReason = null;
  created: CreateGatewayOrderInput[] = [];
  failNext = false;
  /** Mutable so a test can pin the unconfigured path without a second class. */
  configured = true;
  /** Mutable for the same reason as `configured`: to pin the no-secret path. */
  webhookConfigured = true;
  /** What the "provider" holds for each order id, and what it was asked. */
  orderPayments = new Map<string, GatewayPayment[]>();
  paymentReads: string[] = [];
  failPaymentsRead = false;

  constructor(private readonly secret: string) {
    super();
  }

  override async fetchOrderPayments(gatewayOrderId: string): Promise<GatewayPayment[]> {
    this.paymentReads.push(gatewayOrderId);
    if (this.failPaymentsRead) throw new Error('gateway unreachable');
    return this.orderPayments.get(gatewayOrderId) ?? [];
  }

  override publishableKeyId(): string {
    return 'rzp_test_publishable';
  }

  override verifyWebhookSignature(rawBody: string, signature: string | undefined): boolean {
    if (typeof signature !== 'string') return false;
    const expected = createHmac('sha256', this.secret)
      .update(`${rawBody}|${this.secret}`)
      .digest('hex');
    return expected === signature;
  }

  override async createOrder(input: CreateGatewayOrderInput): Promise<GatewayOrder> {
    this.created.push(input);
    if (this.failNext) throw new Error('gateway down');
    return {
      gatewayOrderId: `order_${this.created.length}`,
      amountMinor: input.amountMinor,
      currency: input.currency,
    };
  }

  sign(body: string): string {
    return createHmac('sha256', this.secret).update(`${body}|${this.secret}`).digest('hex');
  }
}

const BUYER = 'user_buyer';
const TARGET = 'user_target';

function seed(prisma: FakePrisma, overrides?: { buyerStatus?: string }): void {
  prisma.users.push(
    {
      id: BUYER,
      status: overrides?.buyerStatus ?? 'ACTIVE',
      setupFeePaidAt: new Date('2026-10-01'),
      networthCategory: 'BELOW_2CR',
    },
    {
      id: TARGET,
      status: 'ACTIVE',
      setupFeePaidAt: new Date('2026-10-01'),
      networthCategory: 'BELOW_2CR',
    },
  );
  prisma.profiles.push({
    id: 'profile_target',
    userId: TARGET,
    firstName: 'Asha',
    status: 'APPROVED',
    visibility: 'ACTIVE',
    deletedAt: null,
  });
  prisma.pricing.push({
    id: 'price_1',
    category: 'BELOW_2CR',
    baseAmount: new Decimal('99.00'),
    gstRate: new Decimal('0.1800'),
    effectiveFrom: new Date('2026-01-01'),
    effectiveTo: null,
  });
}

async function makeService() {
  const prisma = new FakePrisma();
  const gateway = new FakeGateway(WEBHOOK_SECRET);
  const clock = new FrozenClock(new Date('2026-10-04T12:00:00.000Z'));
  const preferences = {
    isDiscoverableBy: async () => true,
  } as unknown as VisibilityPreferenceService;

  // A recorder rather than the real service: what matters here is that the row
  // is written with the right event, recipient and payload, and a fake keeps the
  // assertion about the notification independent of the notifications module.
  const notifications = {
    created: [] as Array<Parameters<NotificationsService['create']>[0]>,
    create(input: Parameters<NotificationsService['create']>[0]) {
      notifications.created.push(input);
      return Promise.resolve({ id: `notif_${notifications.created.length}`, ...input });
    },
  };

  const service = new PaymentsService(
    prisma as never,
    clock,
    gateway,
    preferences,
    notifications as unknown as NotificationsService,
  );
  return { service, prisma, gateway, clock, preferences, notifications };
}

/** A captured-payment webhook body, signed and ready to deliver. */
function capture(
  gateway: FakeGateway,
  orderId: string,
  amountMinor: number,
  extra: Record<string, unknown> = {},
) {
  const body = JSON.stringify({
    event: 'payment.captured',
    payload: {
      entity: {
        id: 'pay_gateway_1',
        entity: 'payment',
        order_id: orderId,
        amount_received: amountMinor,
        currency: 'INR',
        method: 'upi',
        status: 'captured',
        ...extra,
      },
    },
  });
  return { body, signature: gateway.sign(body) };
}

describe('PaymentsService — order creation', () => {
  it('prices the unlock from pricing_config and sends paise to the gateway', async () => {
    const { service, prisma, gateway } = await makeService();
    seed(prisma);

    const order = await service.createUnlockOrder(BUYER, 'profile_target');

    // 99.00 base + 18% GST = 116.82, and the gateway must receive 11682 paise.
    // Sending "116.82" would be a 100x undercharge that still looks correct in
    // the API response.
    expect(order.amount.total_amount).toBe('116.82');
    expect(gateway.created[0].amountMinor).toBe(11682);
    expect(order.gateway_order_id).toBe('order_1');
    // The client cannot open checkout without the publishable key, so it has to
    // travel with the order rather than be configured into the app.
    expect(order.key_id).toBe('rzp_test_publishable');
    expect(order.profile).toEqual({ profile_id: 'profile_target', first_name: 'Asha' });

    const payment = prisma.payments[0];
    expect(payment.status).toBe('PENDING');
    expect(payment.gatewayOrderId).toBe('order_1');
    // The snapshot is what a later price change must not alter.
    expect(payment.totalAmount.toFixed(2)).toBe('116.82');
    expect(payment.pricingConfigId).toBe('price_1');
    expect(payment.targetProfileId).toBe('profile_target');
  });

  it('never takes the amount from the client', async () => {
    const { service, prisma } = await makeService();
    seed(prisma);
    // The request type has no amount field at all; this asserts the schema
    // stays that way by checking the price is derived from the band.
    await service.createUnlockOrder(BUYER, 'profile_target', 'idem-1');
    expect(prisma.payments[0].baseAmount.toFixed(2)).toBe('99.00');
  });

  it('refuses a buyer who has not paid the setup fee (D9)', async () => {
    const { service, prisma } = await makeService();
    seed(prisma, { buyerStatus: 'AWAITING_SETUP_FEE' });

    await expect(service.createUnlockOrder(BUYER, 'profile_target')).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(prisma.payments).toHaveLength(0);
    expect(prisma.unlocks).toHaveLength(0);
  });

  it('refuses a buyer who has not been verified', async () => {
    const { service, prisma } = await makeService();
    seed(prisma, { buyerStatus: 'PENDING_VERIFICATION' });

    await expect(service.createUnlockOrder(BUYER, 'profile_target')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('hides a profile outside the visibility scope behind the same 404', async () => {
    const { service, prisma, preferences } = await makeService();
    seed(prisma);
    (preferences as unknown as { isDiscoverableBy: () => Promise<boolean> }).isDiscoverableBy =
      async () => false;

    // Same exception and same message as a profile that does not exist, so the
    // endpoint is not an existence oracle for ids outside the caller's scope.
    await expect(service.createUnlockOrder(BUYER, 'profile_target')).rejects.toThrow(
      NotFoundException,
    );
    await expect(service.createUnlockOrder(BUYER, 'does_not_exist')).rejects.toThrow(
      'Profile not found',
    );
  });

  it('refuses a withdrawn profile', async () => {
    const { service, prisma } = await makeService();
    seed(prisma);
    prisma.profiles[0].visibility = 'PAUSED';

    await expect(service.createUnlockOrder(BUYER, 'profile_target')).rejects.toThrow(
      'Profile not found',
    );
  });

  it('refuses to let a user unlock their own profile', async () => {
    const { service, prisma } = await makeService();
    seed(prisma);
    prisma.profiles[0].userId = BUYER;

    await expect(service.createUnlockOrder(BUYER, 'profile_target')).rejects.toThrow(
      'Profile not found',
    );
  });

  it('reuses the same order when an idempotency key is replayed', async () => {
    const { service, prisma, gateway } = await makeService();
    seed(prisma);

    const first = await service.createUnlockOrder(BUYER, 'profile_target', 'idem-key');
    const second = await service.createUnlockOrder(BUYER, 'profile_target', 'idem-key');

    expect(second.gateway_order_id).toBe(first.gateway_order_id);
    expect(second.payment_id).toBe(first.payment_id);
    // One payment, one gateway call: a retried request must not be chargeable
    // twice.
    expect(prisma.payments).toHaveLength(1);
    expect(gateway.created).toHaveLength(1);
  });

  // A client retries precisely when it does not know whether its first attempt
  // landed, which is exactly when the world has moved on underneath it. These
  // tests pin that a retry still finds the order it already has.
  describe('idempotent replay when the world has moved on', () => {
    /** A user at the setup-fee step, which is where the fee is offered. */
    function seedAwaitingFee(prisma: FakePrisma): string {
      const id = 'user_fee';
      prisma.users.push({
        id,
        status: 'AWAITING_SETUP_FEE',
        setupFeePaidAt: null,
        networthCategory: 'BELOW_2CR',
      });
      return id;
    }

    it('replays an unlock order after the target profile disappears', async () => {
      const { service, prisma, gateway } = await makeService();
      seed(prisma);

      const first = await service.createUnlockOrder(BUYER, 'profile_target', 'idem-key');
      // The target is deleted between the request and the retry.
      prisma.profiles.length = 0;

      const second = await service.createUnlockOrder(BUYER, 'profile_target', 'idem-key');

      // Checking eligibility first would have answered this with a 404, leaving
      // the caller unable to find the order it already has.
      expect(second.payment_id).toBe(first.payment_id);
      expect(gateway.created).toHaveLength(1);
    });

    it('replays a setup fee order after the fee has already been paid', async () => {
      const { service, prisma, gateway } = await makeService();
      const feeUser = seedAwaitingFee(prisma);

      const first = await service.createSetupFeeOrder(feeUser, 'fee-key');
      // The successful path itself flips these, so the guards below the
      // idempotency check would reject the retry with "already paid".
      const user = prisma.users.find((u) => u.id === feeUser)!;
      user.setupFeePaidAt = new Date();
      user.status = 'ACTIVE';

      const second = await service.createSetupFeeOrder(feeUser, 'fee-key');

      expect(second.payment_id).toBe(first.payment_id);
      expect(gateway.created).toHaveLength(1);
    });

    it('replays an unlock order after the target pauses visibility', async () => {
      const { service, prisma } = await makeService();
      seed(prisma);

      const first = await service.createUnlockOrder(BUYER, 'profile_target', 'idem-key');
      prisma.profiles[0].visibility = 'PAUSED';

      expect(
        (await service.createUnlockOrder(BUYER, 'profile_target', 'idem-key')).payment_id,
      ).toBe(first.payment_id);
    });

    it('returns a replayed unlock order that satisfies the payment contract', async () => {
      const { service, prisma } = await makeService();
      seed(prisma);
      await service.createUnlockOrder(BUYER, 'profile_target', 'idem-key');

      const replay = await service.createUnlockOrder(BUYER, 'profile_target', 'idem-key');

      // Regression: the replay used to echo `first_name: ''`, which fails
      // `min(1)` and would be rejected by any client validating the response.
      expect(PaymentOrderSchema.parse(replay)).toEqual(replay);
      expect(replay.profile).toEqual({ profile_id: 'profile_target', first_name: 'Asha' });
    });

    it('omits the target on a replay when the profile is gone', async () => {
      const { service, prisma } = await makeService();
      seed(prisma);
      await service.createUnlockOrder(BUYER, 'profile_target', 'idem-key');
      prisma.profiles.length = 0;

      const replay = await service.createUnlockOrder(BUYER, 'profile_target', 'idem-key');

      // An order has to be able to outlive its target (the GAP-1 case). Inventing
      // a name would tell the buyer they are paying for a profile that is gone.
      expect(replay.profile).toBeUndefined();
      expect(PaymentOrderSchema.parse(replay)).toEqual(replay);
    });

    it("never replays another user's order for a colliding key", async () => {
      const { service, prisma, gateway } = await makeService();
      seed(prisma);
      prisma.users.push({
        id: 'user_third',
        status: 'ACTIVE',
        setupFeePaidAt: new Date('2026-10-01'),
        networthCategory: 'BELOW_2CR',
      });

      const buyers = await service.createUnlockOrder(BUYER, 'profile_target', 'collide');

      // `idempotencyKey` is globally unique, so a lookup by key alone would hand
      // this caller someone else's payment id and gateway order id. Keys are
      // generated, not secrets, so this must not depend on them being secret.
      await expect(
        service.createUnlockOrder('user_third', 'profile_target', 'collide'),
      ).rejects.toThrow();
      expect(gateway.created).toHaveLength(1);
      expect(prisma.payments).toHaveLength(1);
      expect(buyers.payment_id).not.toBe('pay_2');
    });

    it('refuses a key already used for a different target', async () => {
      const { service, prisma } = await makeService();
      seed(prisma);
      prisma.profiles.push({
        id: 'profile_two',
        userId: TARGET,
        firstName: 'Bela',
        status: 'APPROVED',
        visibility: 'ACTIVE',
        deletedAt: null,
      });
      await service.createUnlockOrder(BUYER, 'profile_target', 'shared-key');

      // Replaying the first target's order here would be a plausible-looking 200
      // answering the wrong question.
      await expect(service.createUnlockOrder(BUYER, 'profile_two', 'shared-key')).rejects.toThrow(
        'already used for a different payment',
      );
    });

    it('refuses to answer the unlock endpoint with a setup-fee order', async () => {
      const { service, prisma } = await makeService();
      seed(prisma);
      const feeUser = seedAwaitingFee(prisma);
      await service.createSetupFeeOrder(feeUser, 'cross-key');

      // The same caller, reusing their key for a different purpose. Because the
      // idempotency check runs ahead of the eligibility guards, this is reported
      // as the conflict it is rather than masked by an eligibility error.
      await expect(
        service.createUnlockOrder(feeUser, 'profile_target', 'cross-key'),
      ).rejects.toThrow('already used for a different payment');
    });

    it("rejects another user's colliding key rather than replaying their order", async () => {
      const { service, prisma } = await makeService();
      seed(prisma);
      prisma.users.push({
        id: 'user_third',
        status: 'ACTIVE',
        setupFeePaidAt: new Date('2026-10-01'),
        networthCategory: 'BELOW_2CR',
      });
      await service.createUnlockOrder(BUYER, 'profile_target', 'collide');

      // A user-scoped lookup finds nothing here, so the globally unique key
      // catches the collision downstream. The important part is that it is a
      // rejection, not the other account's order.
      await expect(
        service.createUnlockOrder('user_third', 'profile_target', 'collide'),
      ).rejects.toThrow();
      expect(prisma.payments).toHaveLength(1);
    });
  });

  it('fails closed when a band has no active price', async () => {
    const { service, prisma } = await makeService();
    seed(prisma);
    prisma.pricing = [];

    await expect(service.createUnlockOrder(BUYER, 'profile_target')).rejects.toThrow(
      'No active price is configured',
    );
    // No hard-coded fallback amount may be charged.
    expect(prisma.payments).toHaveLength(0);
  });

  it('quotes the flat setup fee with GST on top (15 -> 17.70)', async () => {
    const { service, prisma, gateway } = await makeService();
    prisma.users.push({
      id: 'user_setup',
      status: 'AWAITING_SETUP_FEE',
      setupFeePaidAt: null,
      networthCategory: 'BELOW_2CR',
    });
    seed(prisma);

    const order = await service.createSetupFeeOrder('user_setup');

    expect(order.amount.base_amount).toBe('15.00');
    expect(order.amount.total_amount).toBe('17.70');
    expect(gateway.created[0].amountMinor).toBe(1770);
  });

  it('refuses a setup fee from a user who has not been verified yet', async () => {
    const { service, prisma } = await makeService();
    prisma.users.push({
      id: 'user_setup',
      status: 'PENDING_VERIFICATION',
      setupFeePaidAt: null,
      networthCategory: 'ABOVE_10CR',
    });
    seed(prisma);

    // Charging now would take money for a state the user cannot yet leave.
    await expect(service.createSetupFeeOrder('user_setup')).rejects.toBeInstanceOf(
      ConflictException,
    );
  });
});

describe('PaymentsService — webhook', () => {
  it('grants a 24-hour unlock on a verified capture', async () => {
    const { service, prisma, gateway, clock } = await makeService();
    seed(prisma);
    await service.createUnlockOrder(BUYER, 'profile_target');

    const { body, signature } = capture(gateway, 'order_1', 11682);
    const ack = await service.handleWebhook(body, signature);

    expect(ack).toEqual({
      received: true,
      event_id: 'payment.captured:pay_gateway_1',
      duplicate: false,
    });

    const payment = prisma.payments[0];
    expect(payment.status).toBe('SUCCESS');
    expect(payment.paidAt).toEqual(clock.now());
    expect(payment.amountVerifiedAt).toEqual(clock.now());

    expect(prisma.unlocks).toHaveLength(1);
    const unlock = prisma.unlocks[0];
    expect(unlock.userId).toBe(BUYER);
    expect(unlock.profileId).toBe('profile_target');
    // Section 15: 24 hours from server time, one instant for both endpoints.
    expect(unlock.unlockedAt.toISOString()).toBe('2026-10-04T12:00:00.000Z');
    expect(unlock.unlockExpiresAt.toISOString()).toBe('2026-10-05T12:00:00.000Z');
    expect(unlock.unlockExpiresAt.getTime() - unlock.unlockedAt.getTime()).toBe(
      UNLOCK_WINDOW_HOURS * 3_600_000,
    );
  });

  it('tells the buyer their unlock is active, once per payment', async () => {
    const { service, prisma, gateway, notifications } = await makeService();
    seed(prisma);
    await service.createUnlockOrder(BUYER, 'profile_target');

    const { body, signature } = capture(gateway, 'order_1', 11682);
    await service.handleWebhook(body, signature);
    // A redelivery of the same capture claims nothing, so it must not notify a
    // second time about a payment the member has already been told about.
    await service.handleWebhook(body, signature);

    expect(notifications.created).toHaveLength(1);
    expect(notifications.created[0]).toMatchObject({
      userId: BUYER,
      event: NOTIFICATION_EVENTS.PAYMENT_SUCCESSFUL,
      channel: 'PUSH',
      payload: {
        profile_id: 'profile_target',
        unlock_expires_at: '2026-10-05T12:00:00.000Z',
      },
    });
  });

  it('refuses a capture whose amount does not match the server snapshot', async () => {
    const { service, prisma, gateway } = await makeService();
    seed(prisma);
    await service.createUnlockOrder(BUYER, 'profile_target');

    // 116.82 is what is owed. Anything else — a tampered client, a stale price,
    // a forged capture — must produce no contact access.
    const { body, signature } = capture(gateway, 'order_1', 1);
    await service.handleWebhook(body, signature);

    expect(prisma.unlocks).toHaveLength(0);
    expect(prisma.payments[0].status).toBe('FAILED');
    expect(prisma.payments[0].failureCode).toBe('AMOUNT_MISMATCH');
  });

  it('refuses a capture in the wrong currency', async () => {
    const { service, prisma, gateway } = await makeService();
    seed(prisma);
    await service.createUnlockOrder(BUYER, 'profile_target');

    const { body, signature } = capture(gateway, 'order_1', 11682, { currency: 'USD' });
    await service.handleWebhook(body, signature);

    expect(prisma.unlocks).toHaveLength(0);
    // Its own code, not AMOUNT_MISMATCH: no two amounts were compared here, so
    // the row says what actually happened to it.
    expect(prisma.payments[0].failureCode).toBe('CURRENCY_MISMATCH');
  });

  it('rejects an unsigned body and writes nothing at all', async () => {
    const { service, prisma, gateway } = await makeService();
    seed(prisma);
    await service.createUnlockOrder(BUYER, 'profile_target');

    const { body } = capture(gateway, 'order_1', 11682);
    await expect(service.handleWebhook(body, 'forged-signature')).rejects.toBeInstanceOf(
      BadRequestException,
    );

    expect(prisma.unlocks).toHaveLength(0);
    expect(prisma.webhooks).toHaveLength(0);
    expect(prisma.payments[0].status).toBe('PENDING');
  });

  it('ignores a redelivery of the same event', async () => {
    const { service, prisma, gateway } = await makeService();
    seed(prisma);
    await service.createUnlockOrder(BUYER, 'profile_target');

    const { body, signature } = capture(gateway, 'order_1', 11682);
    await service.handleWebhook(body, signature);
    const second = await service.handleWebhook(body, signature);

    expect(second.duplicate).toBe(true);
    // The replay must not create a second unlock even though it arrived after
    // the first one committed.
    expect(prisma.unlocks).toHaveLength(1);
  });

  it('ignores order.paid when the capture already settled the payment', async () => {
    const { service, prisma, gateway } = await makeService();
    seed(prisma);
    await service.createUnlockOrder(BUYER, 'profile_target');

    const captured = capture(gateway, 'order_1', 11682);
    await service.handleWebhook(captured.body, captured.signature);

    // Razorpay sends both events for one payment. They have different entity
    // ids, so the event key differs and only the payment status guard stops a
    // second unlock.
    const paidBody = JSON.stringify({
      event: 'order.paid',
      payload: {
        entity: {
          id: 'order_1',
          entity: 'order',
          amount_paid: 11682,
          currency: 'INR',
          status: 'paid',
        },
      },
    });
    await service.handleWebhook(paidBody, gateway.sign(paidBody));

    expect(prisma.unlocks).toHaveLength(1);
  });

  it('records a failed payment without granting anything', async () => {
    const { service, prisma, gateway } = await makeService();
    seed(prisma);
    await service.createUnlockOrder(BUYER, 'profile_target');

    const body = JSON.stringify({
      event: 'payment.failed',
      payload: {
        entity: {
          id: 'pay_gateway_bad',
          order_id: 'order_1',
          error_code: 'BAD_CARD_ERROR',
          error_description: 'card declined',
          currency: 'INR',
        },
      },
    });
    await service.handleWebhook(body, gateway.sign(body));

    expect(prisma.unlocks).toHaveLength(0);
    expect(prisma.payments[0].status).toBe('FAILED');
    expect(prisma.payments[0].failureCode).toBe('BAD_CARD_ERROR');
  });

  it('activates the account on a setup fee capture and never mints an unlock', async () => {
    const { service, prisma, gateway } = await makeService();
    prisma.users.push({
      id: 'user_setup',
      status: 'AWAITING_SETUP_FEE',
      setupFeePaidAt: null,
      networthCategory: 'BELOW_2CR',
    });
    seed(prisma);
    await service.createSetupFeeOrder('user_setup');

    const { body, signature } = capture(gateway, 'order_1', 1770);
    await service.handleWebhook(body, signature);

    const user = prisma.users.find((u) => u.id === 'user_setup');
    expect(user?.status).toBe('ACTIVE');
    expect(user?.setupFeePaidAt).toBeInstanceOf(Date);
    // The setup fee is a platform charge, never a contact disclosure.
    expect(prisma.unlocks).toHaveLength(0);
  });

  it('tells the member their profile went active on a setup fee capture', async () => {
    const { service, prisma, gateway, notifications } = await makeService();
    prisma.users.push({
      id: 'user_setup',
      status: 'AWAITING_SETUP_FEE',
      setupFeePaidAt: null,
      networthCategory: 'BELOW_2CR',
    });
    seed(prisma);
    await service.createSetupFeeOrder('user_setup');

    const { body, signature } = capture(gateway, 'order_1', 1770);
    await service.handleWebhook(body, signature);

    expect(notifications.created).toEqual([
      expect.objectContaining({
        userId: 'user_setup',
        event: NOTIFICATION_EVENTS.SETUP_FEE_PAID,
        channel: 'PUSH',
      }),
    ]);
  });

  it('does not reactivate an account that was suspended mid-payment', async () => {
    const { service, prisma, gateway } = await makeService();
    prisma.users.push({
      id: 'user_setup',
      status: 'AWAITING_SETUP_FEE',
      setupFeePaidAt: null,
      networthCategory: 'BELOW_2CR',
    });
    seed(prisma);
    await service.createSetupFeeOrder('user_setup');
    prisma.users.find((u) => u.id === 'user_setup')!.status = 'SUSPENDED';

    const { body, signature } = capture(gateway, 'order_1', 1770);
    await service.handleWebhook(body, signature);

    expect(prisma.users.find((u) => u.id === 'user_setup')?.status).toBe('SUSPENDED');
    expect(prisma.payments[0].status).toBe('SUCCESS');
  });

  it('keeps the money but grants no contact when the target vanished (GAP-1)', async () => {
    const { service, prisma, gateway } = await makeService();
    seed(prisma);
    await service.createUnlockOrder(BUYER, 'profile_target');

    // Deleted between order and capture. The payment genuinely succeeded, so it
    // is recorded as such for reconciliation, but a ContactUnlock row would
    // promise contact access that cannot be delivered.
    prisma.profiles[0].deletedAt = new Date('2026-10-04T11:00:00.000Z');

    const { body, signature } = capture(gateway, 'order_1', 11682);
    await service.handleWebhook(body, signature);

    expect(prisma.unlocks).toHaveLength(0);
    expect(prisma.payments[0].status).toBe('SUCCESS');
    expect(prisma.payments[0].failureCode).toBe('TARGET_UNAVAILABLE');
  });

  it('acknowledges an event type it does not handle', async () => {
    const { service, prisma, gateway } = await makeService();
    seed(prisma);
    await service.createUnlockOrder(BUYER, 'profile_target');

    const body = JSON.stringify({
      event: 'subscription.activated',
      payload: { entity: { id: 'sub_1' } },
    });
    const ack = await service.handleWebhook(body, gateway.sign(body));

    // A provider adding an event must not become an outage or a retry storm.
    expect(ack.received).toBe(true);
    expect(prisma.unlocks).toHaveLength(0);
  });

  it('rejects a body that is not JSON after a valid signature', async () => {
    const { service, gateway } = await makeService();
    const body = 'not json';
    await expect(service.handleWebhook(body, gateway.sign(body))).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('rejects a delivery with no entity id, since it has no stable idempotency key', async () => {
    const { service, gateway } = await makeService();
    const body = JSON.stringify({ event: 'payment.captured', payload: { entity: {} } });
    await expect(service.handleWebhook(body, gateway.sign(body))).rejects.toThrow(
      /event type or entity id/,
    );
  });

  it('does nothing for a capture against an order it never created', async () => {
    const { service, prisma, gateway } = await makeService();
    seed(prisma);

    const { body, signature } = capture(gateway, 'order_unknown', 11682);
    await service.handleWebhook(body, signature);

    expect(prisma.unlocks).toHaveLength(0);
    expect(prisma.payments).toHaveLength(0);
  });
});

describe('PaymentsService — status', () => {
  it('returns the window and remaining time from server time', async () => {
    const { service, prisma, gateway, clock } = await makeService();
    seed(prisma);
    await service.createUnlockOrder(BUYER, 'profile_target');
    const captured = capture(gateway, 'order_1', 11682);
    await service.handleWebhook(captured.body, captured.signature);

    clock.advance(3_600_000);
    const status = await service.getStatus(BUYER, prisma.payments[0].id);

    expect(status.status).toBe('SUCCESS');
    expect(status.unlock?.status).toBe('ACTIVE');
    expect(status.unlock?.remaining_ms).toBe(UNLOCK_WINDOW_HOURS * 3_600_000 - 3_600_000);
    expect(status.amount.gst_rate).toBe('0.1800');
  });

  it('reports an elapsed window as EXPIRED', async () => {
    const { service, prisma, gateway, clock } = await makeService();
    seed(prisma);
    await service.createUnlockOrder(BUYER, 'profile_target');
    const captured = capture(gateway, 'order_1', 11682);
    await service.handleWebhook(captured.body, captured.signature);

    clock.advance((UNLOCK_WINDOW_HOURS + 1) * 3_600_000);
    const status = await service.getStatus(BUYER, prisma.payments[0].id);

    expect(status.unlock?.status).toBe('EXPIRED');
    expect(status.unlock?.remaining_ms).toBe(0);
  });

  it("cannot read another user's payment", async () => {
    const { service, prisma, gateway } = await makeService();
    seed(prisma);
    await service.createUnlockOrder(BUYER, 'profile_target');
    const captured = capture(gateway, 'order_1', 11682);
    await service.handleWebhook(captured.body, captured.signature);

    await expect(service.getStatus(TARGET, prisma.payments[0].id)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});

/**
 * The recovery sweep.
 *
 * The failure being repaired happens at the provider, not here: Razorpay
 * captured a payment and its webhook was lost because this API was asleep. These
 * tests pin the two things that matter about the repair — that a capture the
 * gateway holds is settled by exactly the same path as a webhook, and that
 * nothing the gateway merely suspects (an unfinished attempt, an unreachable
 * API) moves any money.
 */
describe('PaymentsService.reconcilePending', () => {
  const ORDER = 'order_1';

  function attempt(overrides: Partial<GatewayPayment> = {}): GatewayPayment {
    return {
      gatewayPaymentId: 'pay_recovered',
      status: 'captured',
      amountMinor: 11682,
      currency: 'INR',
      method: 'upi',
      raw: { id: 'pay_recovered', status: 'captured', amount: 11682, currency: 'INR' },
      ...overrides,
    };
  }

  it('settles a capture the webhook never delivered', async () => {
    const { service, prisma, gateway, notifications } = await makeService();
    seed(prisma);
    await service.createUnlockOrder(BUYER, 'profile_target');
    gateway.orderPayments.set(ORDER, [attempt()]);

    const summary = await service.reconcilePending();

    expect(summary).toMatchObject({ checked: 1, settled: 1, unpaid: 0, failed: 0 });
    expect(prisma.payments[0].status).toBe('SUCCESS');
    expect(prisma.payments[0].amountVerifiedAt).toBeInstanceOf(Date);
    expect(prisma.unlocks).toHaveLength(1);
    // The recovery is filed under the event key Razorpay's own delivery would
    // have used, so a webhook arriving later is recognised as a duplicate rather
    // than settling the same money twice.
    expect(prisma.webhooks).toEqual([
      expect.objectContaining({
        eventId: 'payment.captured:pay_recovered',
        eventType: 'payment.captured',
        paymentId: 'pay_1',
      }),
    ]);
    expect(prisma.webhooks[0]?.processedAt).toBeInstanceOf(Date);
    expect(notifications.created[0]).toMatchObject({
      event: NOTIFICATION_EVENTS.PAYMENT_SUCCESSFUL,
      userId: BUYER,
    });
  });

  it('does not settle or announce anything a second time', async () => {
    const { service, prisma, gateway, notifications } = await makeService();
    seed(prisma);
    await service.createUnlockOrder(BUYER, 'profile_target');
    gateway.orderPayments.set(ORDER, [attempt()]);

    await service.reconcilePending();
    const second = await service.reconcilePending();

    // A settled row is no longer a candidate, so the second sweep does not even
    // ask the gateway about it.
    expect(second.checked).toBe(0);
    expect(gateway.paymentReads).toHaveLength(1);
    expect(prisma.unlocks).toHaveLength(1);
    expect(notifications.created).toHaveLength(1);
  });

  it('leaves an order alone while the gateway holds no captured attempt', async () => {
    const { service, prisma, gateway } = await makeService();
    seed(prisma);
    await service.createUnlockOrder(BUYER, 'profile_target');
    gateway.orderPayments.set(ORDER, [attempt({ status: 'failed' })]);

    const summary = await service.reconcilePending();

    expect(summary).toMatchObject({ checked: 1, settled: 0, unpaid: 1, failed: 0 });
    // A failed attempt is not written as FAILED here: the member may retry
    // against the same order, and a terminal row would then refuse the capture.
    expect(prisma.payments[0].status).toBe('PENDING');
    expect(prisma.webhooks).toHaveLength(0);
  });

  it('never grants an amount that does not match its own snapshot', async () => {
    const { service, prisma, gateway } = await makeService();
    seed(prisma);
    await service.createUnlockOrder(BUYER, 'profile_target');
    gateway.orderPayments.set(ORDER, [attempt({ amountMinor: 100 })]);

    const summary = await service.reconcilePending();

    expect(summary.settled).toBe(0);
    expect(summary.failed).toBe(1);
    expect(prisma.payments[0].status).toBe('FAILED');
    expect(prisma.payments[0].failureCode).toBe('AMOUNT_MISMATCH');
    expect(prisma.unlocks).toHaveLength(0);
  });

  it('survives an unreachable gateway without touching the row', async () => {
    const { service, prisma, gateway } = await makeService();
    seed(prisma);
    await service.createUnlockOrder(BUYER, 'profile_target');
    gateway.failPaymentsRead = true;

    const summary = await service.reconcilePending();

    expect(summary).toMatchObject({ checked: 1, settled: 0, failed: 1 });
    expect(prisma.payments[0].status).toBe('PENDING');
  });

  it('asks nothing at all when payments are not configured', async () => {
    const { service, gateway } = await makeService();
    gateway.configured = false;

    const summary = await service.reconcilePending();

    expect(summary).toEqual({ checked: 0, settled: 0, unpaid: 0, failed: 0 });
    expect(gateway.paymentReads).toHaveLength(0);
  });
});

/**
 * The pass that needs no vendor at all.
 *
 * `handleWebhook` records the delivery before it settles anything, so a
 * delivery that arrived and then lost its handler leaves a row with a verified
 * payload and no `processedAt`. These tests pin the two properties that matter:
 * the row is replayed through the same handler the live webhook uses, and it is
 * never replayed while the live handler might still be working on it.
 */
describe('PaymentsService.replayRecordedWebhooks', () => {
  const ORDER = 'order_1';
  // Inside the window and well past the two-minute grace; the frozen clock is
  // 12:00, so this is two hours old.
  const AT = new Date('2026-10-04T10:00:00.000Z');

  function capturedBody(overrides: Record<string, unknown> = {}) {
    return {
      event: 'payment.captured',
      payload: {
        entity: {
          id: 'pay_recorded',
          entity: 'payment',
          order_id: ORDER,
          amount_received: 11682,
          currency: 'INR',
          method: 'upi',
          status: 'captured',
          ...overrides,
        },
      },
    };
  }

  function record(prisma: FakePrisma, overrides: Partial<WebhookRow> = {}): WebhookRow {
    const row: WebhookRow = {
      provider: 'RAZORPAY',
      eventId: 'payment.captured:pay_recorded',
      eventType: 'payment.captured',
      payload: capturedBody(),
      processedAt: null,
      paymentId: null,
      processingError: null,
      replayAttempts: 0,
      replayError: null,
      lastReplayAttemptAt: null,
      createdAt: AT,
      ...overrides,
    };
    prisma.webhooks.push(row);
    return row;
  }

  it('settles a recorded delivery without asking the gateway anything', async () => {
    const { service, prisma, gateway, notifications } = await makeService();
    seed(prisma);
    await service.createUnlockOrder(BUYER, 'profile_target');
    const row = record(prisma);

    const summary = await service.replayRecordedWebhooks();

    expect(summary).toEqual({ checked: 1, replayed: 1, skipped: 0, failed: 0 });
    expect(prisma.payments[0].status).toBe('SUCCESS');
    expect(prisma.unlocks).toHaveLength(1);
    expect(notifications.created[0]).toMatchObject({
      event: NOTIFICATION_EVENTS.PAYMENT_SUCCESSFUL,
    });
    expect(row.processedAt).toBeInstanceOf(Date);
    expect(row.paymentId).toBe('pay_1');
    // The point of this pass: the payload came out of our own table, so it
    // recovers money while the providers are unreachable.
    expect(gateway.paymentReads).toHaveLength(0);
  });

  it('does not replay a delivery the live handler already failed', async () => {
    const { service, prisma } = await makeService();
    seed(prisma);
    await service.createUnlockOrder(BUYER, 'profile_target');
    const row = record(prisma, { processingError: 'database is on fire' });

    const summary = await service.replayRecordedWebhooks();

    // Counted so it is visible in the sweep line, never retried: the live
    // handler already ran this payload and recorded why it could not be applied.
    // Not even attempted, so it does not take a slot in the batch.
    expect(summary).toEqual({ checked: 0, replayed: 0, skipped: 1, failed: 0 });
    expect(row.processedAt).toBeNull();
    expect(row.replayAttempts).toBe(0);
    expect(prisma.payments[0].status).toBe('PENDING');
  });

  it('keeps the rows the live handler failed out of the batch, so they cannot starve it', async () => {
    const { service, prisma } = await makeService();
    seed(prisma);
    await service.createUnlockOrder(BUYER, 'profile_target');

    // A full batch of permanently rejected deliveries, every one of them older
    // than the only row that can still recover. A query that fetched them and
    // skipped them in code would spend the whole batch here and never reach it.
    for (let i = 0; i < 25; i += 1) {
      record(prisma, {
        eventId: `payment.captured:pay_stuck_${i}`,
        payload: capturedBody({ id: `pay_stuck_${i}` }),
        processingError: 'database is on fire',
        createdAt: new Date(AT.getTime() - (i + 1) * 60_000),
      });
    }
    const recoverable = record(prisma);

    const summary = await service.replayRecordedWebhooks();

    expect(summary).toEqual({ checked: 1, replayed: 1, skipped: 25, failed: 0 });
    expect(recoverable.processedAt).toBeInstanceOf(Date);
    expect(prisma.unlocks).toHaveLength(1);
  });

  it('leaves a delivery inside the grace window to the live handler', async () => {
    const { service, prisma } = await makeService();
    seed(prisma);
    await service.createUnlockOrder(BUYER, 'profile_target');
    // Thirty seconds old: a webhook may still be mid-flight on another instance.
    record(prisma, { createdAt: new Date('2026-10-04T11:59:30.000Z') });

    const summary = await service.replayRecordedWebhooks();

    expect(summary).toEqual({ checked: 0, replayed: 0, skipped: 0, failed: 0 });
    expect(prisma.payments[0].status).toBe('PENDING');
  });

  it('is idempotent: a replay already processed is not replayed again', async () => {
    const { service, prisma, notifications } = await makeService();
    seed(prisma);
    await service.createUnlockOrder(BUYER, 'profile_target');
    record(prisma);

    await service.replayRecordedWebhooks();
    const second = await service.replayRecordedWebhooks();

    expect(second).toEqual({ checked: 0, replayed: 0, skipped: 0, failed: 0 });
    expect(prisma.unlocks).toHaveLength(1);
    expect(notifications.created).toHaveLength(1);
  });

  it('retries a delivery whose replay failed, and settles it once the failure passes', async () => {
    const { service, prisma, notifications } = await makeService();
    seed(prisma);
    await service.createUnlockOrder(BUYER, 'profile_target');
    const row = record(prisma);

    // The transient failure this pass exists to survive: recorded, then the
    // database drops the connection on the way to settlement.
    const read = prisma.payment.findUnique;
    let blip = true;
    prisma.payment.findUnique = async (args) => {
      if (blip) {
        blip = false;
        throw new Error('Connection terminated unexpectedly');
      }
      return read(args);
    };

    const first = await service.replayRecordedWebhooks();

    expect(first).toEqual({ checked: 1, replayed: 0, skipped: 0, failed: 1 });
    expect(row.processedAt).toBeNull();
    // The live handler never rejected this payload, so nothing may park it.
    expect(row.processingError).toBeNull();
    expect(row.replayAttempts).toBe(1);
    expect(row.replayError).toContain('Connection terminated');

    // Next sweep: the row is still eligible, so the money is recovered.
    const second = await service.replayRecordedWebhooks();

    expect(second).toEqual({ checked: 1, replayed: 1, skipped: 0, failed: 0 });
    expect(prisma.payments[0].status).toBe('SUCCESS');
    expect(prisma.unlocks).toHaveLength(1);
    expect(notifications.created).toHaveLength(1);
    expect(row.processedAt).toBeInstanceOf(Date);
  });

  it('records a payload it cannot re-parse without treating it as a verdict', async () => {
    const { service, prisma } = await makeService();
    seed(prisma);
    await service.createUnlockOrder(BUYER, 'profile_target');
    const row = record(prisma, { payload: { event: 'payment.captured' } });

    const summary = await service.replayRecordedWebhooks();

    expect(summary).toEqual({ checked: 1, replayed: 0, skipped: 0, failed: 1 });
    // Its own fields, never `processingError`: that column is the live handler's
    // verdict, and writing this here would park the delivery for good.
    expect(row.processingError).toBeNull();
    expect(row.replayAttempts).toBe(1);
    expect(row.replayError).toContain('missing an event type or entity id');
    expect(row.lastReplayAttemptAt).toBeInstanceOf(Date);

    // Still eligible: the next sweep tries again and the rising attempt count is
    // what shows this payload is not a transient failure.
    const second = await service.replayRecordedWebhooks();
    expect(second).toEqual({ checked: 1, replayed: 0, skipped: 0, failed: 1 });
    expect(row.replayAttempts).toBe(2);
    expect(row.processedAt).toBeNull();
  });

  it('asks nothing at all when no webhook secret is configured', async () => {
    const { service, prisma, gateway } = await makeService();
    seed(prisma);
    await service.createUnlockOrder(BUYER, 'profile_target');
    record(prisma);
    gateway.webhookConfigured = false;

    const summary = await service.replayRecordedWebhooks();

    // Nothing is ever recorded without a verified delivery, so a deployment with
    // no secret has no rows and gets no query.
    expect(summary).toEqual({ checked: 0, replayed: 0, skipped: 0, failed: 0 });
    expect(prisma.payments[0].status).toBe('PENDING');
  });
});

// ---------------------------------------------------------------------------
// Play Billing
// ---------------------------------------------------------------------------

/** The products a test build knows, keyed the way `productIdFor` reads them. */
const PLAY_PRODUCTS: Record<string, string> = {
  SETUP_FEE: 'setup_fee',
  BELOW_2CR: 'unlock_below_2cr',
  TWO_CR_TO_FIVE_CR: 'unlock_two_to_five',
  FIVE_CR_TO_TEN_CR: 'unlock_five_to_ten',
  ABOVE_10CR: 'unlock_above_ten',
};

/** A Play provider whose answer the test decides. */
class FakePlayGateway extends PaymentGateway {
  readonly provider = 'PLAY' as const;
  readonly disabledReason = null;
  readonly configured = true;
  readonly webhookConfigured = true;
  /** What Google would answer for the next read. */
  purchase: PlayPurchase = {
    productId: 'unlock_below_2cr',
    purchaseToken: 'token_1',
    orderId: 'GPA.1111-2222',
    purchaseState: 0,
    acknowledgementState: 0,
    amountMinor: 11682,
    currency: 'INR',
    quantity: 1,
    purchaseType: 0,
    raw: { orderId: 'GPA.1111-2222' },
  };
  reads: { productId: string; token: string }[] = [];
  acknowledged: { productId: string; token: string }[] = [];
  failRead: 'refused' | 'down' | null = null;

  productIdFor(purpose: string, category: string | null): string {
    return purpose === 'SETUP_FEE'
      ? PLAY_PRODUCTS.SETUP_FEE
      : (PLAY_PRODUCTS[category ?? ''] ?? '');
  }

  async verifyPurchase(productId: string, purchaseToken: string): Promise<PlayPurchase> {
    this.reads.push({ productId, token: purchaseToken });
    if (this.failRead === 'refused') throw new PlayPurchaseRejected('no such purchase');
    if (this.failRead === 'down') throw new Error('play unreachable');
    return { ...this.purchase, productId, purchaseToken };
  }

  async acknowledgePurchase(productId: string, purchaseToken: string): Promise<void> {
    this.acknowledged.push({ productId, token: purchaseToken });
  }

  verifyWebhookSignature(): boolean {
    return false;
  }

  publishableKeyId(): string {
    return '';
  }

  async createOrder(input: CreateGatewayOrderInput): Promise<GatewayOrder> {
    // The same reference the real provider mints: our payment id, prefixed.
    return {
      gatewayOrderId: playOrderReference(input.receipt),
      amountMinor: input.amountMinor,
      currency: input.currency,
    };
  }

  async fetchOrderPayments(): Promise<GatewayPayment[]> {
    return [];
  }
}

async function makePlayService() {
  const prisma = new FakePrisma();
  const gateway = new FakePlayGateway();
  const clock = new FrozenClock(new Date('2026-10-04T12:00:00.000Z'));
  const preferences = {
    isDiscoverableBy: async () => true,
  } as unknown as VisibilityPreferenceService;
  const notifications = {
    created: [] as Array<Parameters<NotificationsService['create']>[0]>,
    create(input: Parameters<NotificationsService['create']>[0]) {
      notifications.created.push(input);
      return Promise.resolve({ id: `notif_${notifications.created.length}`, ...input });
    },
  };

  const service = new PaymentsService(
    prisma as never,
    clock,
    gateway,
    preferences,
    notifications as unknown as NotificationsService,
  );
  return { service, prisma, gateway, notifications };
}

describe('PaymentsService — Play Billing', () => {
  it('opens a Play order without a vendor call, naming the product to buy', async () => {
    const { service, prisma } = await makePlayService();
    seed(prisma);

    const order = await service.createUnlockOrder(BUYER, 'profile_target');

    expect(order.gateway).toBe('PLAY');
    // Nothing has been paid yet: the reference is ours, and it is what the
    // purchase later settles against.
    expect(order.gateway_order_id).toBe(playOrderReference(order.payment_id));
    expect(order.product_id).toBe('unlock_below_2cr');
    // A Play order carries no publishable key; that half belongs to Razorpay.
    expect(order.key_id).toBeUndefined();
    // The response still satisfies the contract the app validates against.
    expect(() => PaymentOrderSchema.parse(order)).not.toThrow();
  });

  it('settles a verified purchase and grants the unlock', async () => {
    const { service, prisma, gateway, notifications } = await makePlayService();
    seed(prisma);
    const order = await service.createUnlockOrder(BUYER, 'profile_target');

    const status = await service.verifyPlayPurchase(BUYER, {
      payment_id: order.payment_id,
      product_id: 'unlock_below_2cr',
      purchase_token: 'token_1',
    });

    expect(status.status).toBe('SUCCESS');
    expect(status.unlock?.status).toBe('ACTIVE');
    expect(prisma.unlocks).toHaveLength(1);
    // The row records who took the money, which is the one thing support cannot
    // reconstruct from the price alone.
    expect(prisma.payments[0].provider).toBe('PLAY');
    expect(prisma.payments[0].gatewayPaymentId).toBe('token_1');
    // Acknowledged, or Play refunds it in three days.
    expect(gateway.acknowledged).toEqual([{ productId: 'unlock_below_2cr', token: 'token_1' }]);
    expect(notifications.created[0].event).toBe(NOTIFICATION_EVENTS.PAYMENT_SUCCESSFUL);
  });

  it('refuses a purchase Play priced differently from the snapshot', async () => {
    const { service, prisma, gateway } = await makePlayService();
    seed(prisma);
    const order = await service.createUnlockOrder(BUYER, 'profile_target');
    // ₹1.00, as Play's own number would report it.
    gateway.purchase.amountMinor = 100;

    await expect(
      service.verifyPlayPurchase(BUYER, {
        payment_id: order.payment_id,
        product_id: 'unlock_below_2cr',
        purchase_token: 'token_1',
      }),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(prisma.unlocks).toHaveLength(0);
    expect(prisma.payments[0].status).toBe('FAILED');
    expect(prisma.payments[0].failureCode).toBe('AMOUNT_MISMATCH');
    // Deliberately unacknowledged: money we refused must go back, and Play only
    // refunds a purchase nobody acknowledged.
    expect(gateway.acknowledged).toHaveLength(0);
  });

  it('settles a purchase Play billed in the buyer’s own currency', async () => {
    const { service, prisma, gateway } = await makePlayService();
    seed(prisma);
    const order = await service.createUnlockOrder(BUYER, 'profile_target');
    // Play charges a buyer outside India in their own currency, so the price it
    // reports is a local price, not the ₹ snapshot the order was priced from.
    // Refusing it left a completed purchase unacknowledged, which Play refunds
    // after three days.
    gateway.purchase.currency = 'USD';
    gateway.purchase.amountMinor = 1416;

    const status = await service.verifyPlayPurchase(BUYER, {
      payment_id: order.payment_id,
      product_id: 'unlock_below_2cr',
      purchase_token: 'token_1',
    });

    expect(status.status).toBe('SUCCESS');
    expect(prisma.unlocks).toHaveLength(1);
    // The snapshot is what the product costs; the local number Play reported is
    // never written into the total (section 36).
    expect(prisma.payments[0].totalAmount.toString()).toBe('116.82');
    expect(prisma.payments[0].currency).toBe('INR');
    expect(gateway.acknowledged).toHaveLength(1);
  });

  it('settles a purchase a promo code paid for, which Play reports at zero', async () => {
    const { service, prisma, gateway } = await makePlayService();
    seed(prisma);
    const order = await service.createUnlockOrder(BUYER, 'profile_target');
    gateway.purchase.purchaseType = 1; // promo
    gateway.purchase.amountMinor = 0;

    const status = await service.verifyPlayPurchase(BUYER, {
      payment_id: order.payment_id,
      product_id: 'unlock_below_2cr',
      purchase_token: 'token_1',
    });

    expect(status.status).toBe('SUCCESS');
    expect(prisma.unlocks).toHaveLength(1);
    // Written off by the code, not written into the snapshot: the payment still
    // records what the product costs.
    expect(prisma.payments[0].totalAmount.toString()).toBe('116.82');
    expect(gateway.acknowledged).toHaveLength(1);
  });

  it('answers a replay of the same token with the settled status', async () => {
    const { service, prisma, gateway } = await makePlayService();
    seed(prisma);
    const order = await service.createUnlockOrder(BUYER, 'profile_target');
    const request = {
      payment_id: order.payment_id,
      product_id: 'unlock_below_2cr',
      purchase_token: 'token_1',
    };

    await service.verifyPlayPurchase(BUYER, request);
    const replay = await service.verifyPlayPurchase(BUYER, request);

    // Idempotent in the way section 40 requires: one purchase, one unlock, and a
    // retry after a dropped response still answers with the truth.
    expect(replay.status).toBe('SUCCESS');
    expect(prisma.unlocks).toHaveLength(1);
    expect(gateway.acknowledged).toHaveLength(2);
  });

  it('refuses a product that is not the one this payment priced', async () => {
    const { service, prisma, gateway } = await makePlayService();
    seed(prisma);
    const order = await service.createUnlockOrder(BUYER, 'profile_target');

    await expect(
      service.verifyPlayPurchase(BUYER, {
        payment_id: order.payment_id,
        // A cheaper band's product for a payment that bought this one.
        product_id: 'unlock_above_ten',
        purchase_token: 'token_1',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    // Refused before Google is even asked, so a wrong product cannot learn
    // whether its token is real.
    expect(gateway.reads).toHaveLength(0);
    expect(prisma.unlocks).toHaveLength(0);
  });

  it('refuses a purchase Play has not completed', async () => {
    const { service, prisma, gateway } = await makePlayService();
    seed(prisma);
    const order = await service.createUnlockOrder(BUYER, 'profile_target');
    gateway.purchase.purchaseState = 2; // pending

    await expect(
      service.verifyPlayPurchase(BUYER, {
        payment_id: order.payment_id,
        product_id: 'unlock_below_2cr',
        purchase_token: 'token_1',
      }),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(prisma.payments[0].status).toBe('PENDING');
    expect(prisma.unlocks).toHaveLength(0);
  });

  it('tells a refused token apart from an unreachable Google', async () => {
    const { service, prisma, gateway } = await makePlayService();
    seed(prisma);
    const order = await service.createUnlockOrder(BUYER, 'profile_target');
    const request = {
      payment_id: order.payment_id,
      product_id: 'unlock_below_2cr',
      purchase_token: 'token_1',
    };

    gateway.failRead = 'refused';
    await expect(service.verifyPlayPurchase(BUYER, request)).rejects.toBeInstanceOf(
      BadRequestException,
    );

    // An outage is a retry, not a verdict: the row stays open and nothing is
    // written, so the member can try again when Google answers.
    gateway.failRead = 'down';
    await expect(service.verifyPlayPurchase(BUYER, request)).rejects.toThrow(
      /could not confirm the purchase/,
    );
    expect(prisma.payments[0].status).toBe('PENDING');
    expect(prisma.unlocks).toHaveLength(0);
  });

  it('does not offer the route in a build that sells another way', async () => {
    const { service, prisma } = await makeService();
    seed(prisma);

    await expect(
      service.verifyPlayPurchase(BUYER, {
        payment_id: 'pay_1',
        product_id: 'unlock_below_2cr',
        purchase_token: 'token_1',
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('leaves the reconciliation sweep with nothing to do', async () => {
    const { service, prisma } = await makePlayService();
    seed(prisma);
    await service.createUnlockOrder(BUYER, 'profile_target');

    // Play has no order-payments read, and an unpaid Play order is the member's
    // own to retry: the sweep must not log an error for it every interval.
    await expect(service.reconcilePending()).resolves.toEqual({
      checked: 0,
      settled: 0,
      unpaid: 0,
      failed: 0,
    });
  });
});
