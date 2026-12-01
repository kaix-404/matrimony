import { AuditService } from '../admin/audit.service';
import { FrozenClock } from '../common/clock/clock.service';
import { RegistrationService } from './registration.service';
import { ReviewAccountService } from './review-account.service';
import { REVIEW_DEFAULT_BANDS } from './review-account';
import type { Env } from '../config/env';

/**
 * Provisioning an allowlisted store reviewer (docs/plan/reviewer-access.md).
 *
 * Four claims are worth pinning, and each is a different way this could be wrong:
 * that a fresh reviewer account really does pass the gates discovery checks; that
 * the second sign-in grants nothing a second time; that a real account whose
 * number happens to be allowlisted is left alone; and that with either setting
 * unset nothing at all happens.
 *
 * The double below models the columns the service reads and the uniqueness the
 * database enforces (one verification row per user, one profile per user, one
 * payment per idempotency key). It throws on a write it does not model, so a step
 * added later cannot be silently skipped by a passing test.
 */

// `unknown`, not `any`: the double stores whatever the service writes, so the
// columns are read through the assertions below rather than trusted here.
type Row = Record<string, unknown>;

const REVIEW_MOBILE = '9000000099';

const env = {
  REVIEW_ACCOUNT_MOBILES: [REVIEW_MOBILE],
  REVIEW_ACCOUNT_CODE: 'review-code-123',
  REVIEW_ACCOUNT_BANDS: [],
} as unknown as Env;

class FakePrisma {
  users: Row[];
  payments: Row[] = [];
  verifications: Row[] = [];
  profiles: Row[] = [];
  partnerPreferences: Row[] = [];
  discoveryCategories: Row[] = [];
  visibilityCategories: Row[] = [];
  auditRows: Row[] = [];

  constructor(users: Row[]) {
    this.users = users;
  }

  $transaction = async <T>(fn: (tx: FakePrisma) => Promise<T>): Promise<T> => fn(this);

  user = {
    findUnique: async ({ where }: { where: { mobile?: string; id?: string } }) => {
      const user = this.users.find(
        (row) => (where.mobile !== undefined && row.mobile === where.mobile) || row.id === where.id,
      );
      if (!user) return null;

      const profile = this.profiles.find((row) => row.userId === user.id);
      return {
        id: user.id,
        mobile: user.mobile,
        email: null,
        status: user.status ?? 'PENDING_VERIFICATION',
        networthCategory: user.networthCategory ?? 'BELOW_2CR',
        isPhoneVerified: true,
        identityVerifiedAt: user.identityVerifiedAt ?? null,
        setupFeePaidAt: user.setupFeePaidAt ?? null,
        deletedAt: user.deletedAt ?? null,
        isAnonymised: false,
        profile: profile ? { status: profile.status } : null,
        payments: this.payments
          .filter((row) => row.userId === user.id)
          .slice(0, 1)
          .map((row) => ({ id: row.id })),
      };
    },
    update: async ({ where, data }: { where: { id: string }; data: Row }) => {
      const user = this.users.find((row) => row.id === where.id);
      if (!user) throw new Error(`No user ${where.id}`);
      Object.assign(user, data);
      return user;
    },
  };

  payment = {
    create: async ({ data }: { data: Row }) => {
      if (
        data.idempotencyKey &&
        this.payments.some((r) => r.idempotencyKey === data.idempotencyKey)
      ) {
        throw new Error('Unique constraint failed on idempotencyKey');
      }
      const row = { id: `pay_${this.payments.length + 1}`, ...data };
      this.payments.push(row);
      return { id: row.id };
    },
  };

  identityVerification = {
    upsert: async ({ where, create }: { where: { userId: string }; create: Row }) => {
      const existing = this.verifications.find((row) => row.userId === where.userId);
      if (existing) return existing;
      const row = { id: `ver_${this.verifications.length + 1}`, ...create };
      this.verifications.push(row);
      return row;
    },
  };

  profile = {
    upsert: async ({ where, create }: { where: { userId: string }; create: Row }) => {
      const existing = this.profiles.find((row) => row.userId === where.userId);
      if (existing) return existing;
      const row = { id: `pro_${this.profiles.length + 1}`, ...create };
      this.profiles.push(row);
      return row;
    },
  };

  partnerPreference = {
    upsert: async ({ where, create }: { where: { userId: string }; create: Row }) => {
      const existing = this.partnerPreferences.find((row) => row.userId === where.userId);
      if (existing) return existing;
      const row = { id: `pref_${this.partnerPreferences.length + 1}`, ...create };
      this.partnerPreferences.push(row);
      return row;
    },
  };

  userDiscoveryCategory = {
    createMany: async ({ data }: { data: Row[] }) => {
      for (const row of data) {
        if (
          !this.discoveryCategories.some(
            (r) => r.userId === row.userId && r.category === row.category,
          )
        ) {
          this.discoveryCategories.push(row);
        }
      }
      return { count: data.length };
    },
  };

  userVisibilityCategory = {
    createMany: async ({ data }: { data: Row[] }) => {
      for (const row of data) {
        if (
          !this.visibilityCategories.some(
            (r) => r.userId === row.userId && r.category === row.category,
          )
        ) {
          this.visibilityCategories.push(row);
        }
      }
      return { count: data.length };
    },
  };

  auditLog = {
    create: async ({ data }: { data: Row }) => {
      this.auditRows.push(data);
      return data;
    },
  };
}

function makeService(overrides: Partial<Env> = {}, users?: Row[]) {
  const prisma = new FakePrisma(
    users ?? [
      {
        id: 'user_review',
        mobile: REVIEW_MOBILE,
        status: 'PENDING_VERIFICATION',
        networthCategory: 'TWO_CR_TO_FIVE_CR',
      },
    ],
  );
  const clock = new FrozenClock(new Date('2026-11-30T10:00:00Z'));
  const audit = new AuditService(prisma as never);
  const service = new ReviewAccountService(prisma as never, clock, audit, {
    ...env,
    ...overrides,
  } as Env);
  return { service, prisma, clock };
}

const actions = (prisma: FakePrisma) => prisma.auditRows.map((row) => row.action);

describe('ReviewAccountService.provision', () => {
  it('gives a fresh reviewer account the entitlement discovery checks', async () => {
    const { service, prisma } = makeService();

    const provisioned = await service.provision(REVIEW_MOBILE);

    expect(provisioned).toBe(true);

    const user = prisma.users[0];
    expect(user.status).toBe('ACTIVE');
    expect(user.identityVerifiedAt).toEqual(new Date('2026-11-30T10:00:00Z'));
    expect(user.setupFeePaidAt).toEqual(new Date('2026-11-30T10:00:00Z'));
    expect(user.setupFeePaymentId).toBe(prisma.payments[0].id);
    expect(user.statusChangeReason).toBe('REVIEW_ACCOUNT');

    // A grant row, not a bare timestamp: the payment list and reconciliation both
    // read Payment, and `0.00` keeps "entitled without paying" legible.
    expect(prisma.payments).toHaveLength(1);
    expect(prisma.payments[0]).toMatchObject({
      userId: 'user_review',
      provider: 'ADMIN_GRANT',
      purpose: 'SETUP_FEE',
      status: 'SUCCESS',
      totalAmount: '0.00',
      currency: 'INR',
    });

    // Marked so it can never be mistaken for a vendor check.
    expect(prisma.verifications).toHaveLength(1);
    expect(prisma.verifications[0]).toMatchObject({
      provider: 'DIGILOCKER',
      status: 'VERIFIED',
      providerReference: 'REVIEW_ACCOUNT',
    });

    expect(prisma.profiles).toHaveLength(1);
    expect(prisma.profiles[0]).toMatchObject({ status: 'APPROVED', visibility: 'ACTIVE' });

    expect(actions(prisma)).toEqual(['review_account.sign_in', 'review_account.provision']);
    // Never the number, never the code.
    expect(JSON.stringify(prisma.auditRows)).not.toContain(REVIEW_MOBILE);
  });

  it('opens every seeded band in both directions', async () => {
    const { service, prisma } = makeService();

    await service.provision(REVIEW_MOBILE);

    // Discovery searches `discoveryCategories`; without them the reviewer's scope
    // resolves to nobody and every screen is empty. Visibility is the acceptance
    // half of the two-way rule, so their own profile can be found too.
    expect(prisma.discoveryCategories.map((row) => row.category).sort()).toEqual(
      [...REVIEW_DEFAULT_BANDS].sort(),
    );
    expect(prisma.visibilityCategories.map((row) => row.category).sort()).toEqual(
      [...REVIEW_DEFAULT_BANDS].sort(),
    );
  });

  it('honours a narrowed band configuration instead of the default four', async () => {
    const { service, prisma } = makeService({ REVIEW_ACCOUNT_BANDS: ['BELOW_2CR'] });

    await service.provision(REVIEW_MOBILE);

    expect(prisma.discoveryCategories.map((row) => row.category)).toEqual(['BELOW_2CR']);
    expect(prisma.visibilityCategories.map((row) => row.category)).toEqual(['BELOW_2CR']);
  });

  it('grants nothing on a second sign-in', async () => {
    const { service, prisma } = makeService();

    await service.provision(REVIEW_MOBILE);
    const second = await service.provision(REVIEW_MOBILE);

    expect(second).toBe(false);
    expect(prisma.payments).toHaveLength(1);
    expect(actions(prisma).filter((action) => action === 'review_account.provision')).toHaveLength(
      1,
    );
    // The sign-in is still recorded: it is a sign-in, and the audit should show it.
    expect(actions(prisma).filter((action) => action === 'review_account.sign_in')).toHaveLength(2);
  });

  it('makes can_discover true, which is what opens the app tabs', async () => {
    const { service, prisma, clock } = makeService();

    await service.provision(REVIEW_MOBILE);

    const registration = new RegistrationService(prisma as never, clock);
    const me = await registration.currentUser('user_review');

    expect(me.can_discover).toBe(true);
    expect(me.identity_verified).toBe(true);
    expect(me.setup_fee_paid).toBe(true);
    expect(me.has_profile).toBe(true);
  });

  it('is entirely off when no review code is configured', async () => {
    const { service, prisma } = makeService({ REVIEW_ACCOUNT_CODE: '' });

    expect(await service.provision(REVIEW_MOBILE)).toBe(false);
    expect(prisma.users[0].status).toBe('PENDING_VERIFICATION');
    expect(prisma.payments).toHaveLength(0);
    expect(prisma.profiles).toHaveLength(0);
    expect(prisma.auditRows).toHaveLength(0);
  });

  it('is entirely off for a number that is not on the allowlist', async () => {
    const { service, prisma } = makeService({}, [
      { id: 'user_other', mobile: '9876543210', status: 'PENDING_VERIFICATION' },
    ]);

    expect(await service.provision('9876543210')).toBe(false);
    expect(prisma.payments).toHaveLength(0);
    expect(prisma.auditRows).toHaveLength(0);
  });

  it('leaves a real account alone, even when its number is on the list', async () => {
    // The risk the plan names: a number colliding with a member's. A payment row
    // means somebody paid for something here, and granting on top of it would
    // misstate their record.
    const { service, prisma } = makeService({}, [
      { id: 'user_paid', mobile: REVIEW_MOBILE, status: 'ACTIVE', setupFeePaidAt: new Date() },
    ]);
    prisma.payments.push({ id: 'pay_real', userId: 'user_paid', purpose: 'UNLOCK' });

    expect(await service.provision(REVIEW_MOBILE)).toBe(false);
    expect(prisma.payments).toHaveLength(1);
    expect(prisma.verifications).toHaveLength(0);
    expect(actions(prisma)).toEqual(['review_account.sign_in']);
  });

  it('does not resurrect a suspended account', async () => {
    const { service, prisma } = makeService({}, [
      { id: 'user_suspended', mobile: REVIEW_MOBILE, status: 'SUSPENDED' },
    ]);

    expect(await service.provision(REVIEW_MOBILE)).toBe(false);
    expect(prisma.users[0].status).toBe('SUSPENDED');
    expect(prisma.payments).toHaveLength(0);
  });

  it('does not resurrect a deleted account', async () => {
    const { service, prisma } = makeService({}, [
      { id: 'user_deleted', mobile: REVIEW_MOBILE, status: 'DELETED', deletedAt: new Date() },
    ]);

    expect(await service.provision(REVIEW_MOBILE)).toBe(false);
    expect(prisma.payments).toHaveLength(0);
  });
});
