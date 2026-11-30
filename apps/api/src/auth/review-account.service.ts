import { Inject, Injectable } from '@nestjs/common';
import { ClockService } from '../common/clock/clock.service';
import { PrismaClient, UserStatus } from '../prisma/prisma-client';
import { AuditService } from '../admin/audit.service';
import { isReviewAccount, reviewAccountBands } from './review-account';
import type { Env } from '../config/env';

/**
 * The profile a reviewer's own account gets, so the two-way discovery rule has
 * something to evaluate.
 *
 * Deliberately obvious: "Store Reviewer" with an about-me that says what it is.
 * A reviewer who opens their own profile should not find invented biography, and
 * a real member who somehow saw it would know immediately.
 */
const REVIEW_PROFILE = {
  firstName: 'Store',
  lastName: 'Reviewer',
  gender: 'PREFER_NOT_TO_SAY',
  dateOfBirth: new Date('1990-01-01T00:00:00.000Z'),
  aboutMe:
    'Store review account created by the API for a store review. Not a member, and no member details are attached to it.',
} as const;

/** Reason written on the payment and audit rows; greppable, and never a member. */
const REVIEW_REASON = 'store review';

/**
 * Gives an allowlisted reviewer a working account on their first sign-in.
 *
 * Three gates stand between a stranger and the product: the SMS code, the
 * identity check and the setup fee. The code is handled in `OtpService` (the
 * configured code stands in for an SMS); this service is the other two, plus the
 * profile row that makes discovery return anything at all.
 *
 * Everything here is a no-op unless the number is on the allowlist *and* the
 * deployment configured a code, so an ordinary registration is byte-for-byte
 * what it was before. That guard is the feature's whole safety argument, and it
 * is asserted in `review-account.service.test.ts`.
 *
 * IDEMPOTENT, AND ONLY EVER ON A FRESH ACCOUNT. An account that already holds an
 * entitlement — a paid setup fee, a real identity check, any payment row at all —
 * is somebody's real account that happens to share a number with the allowlist,
 * and granting to it would misstate their payments and overwrite a real
 * verification. Registration is idempotent on mobile, so this can run on every
 * reviewer sign-in; the second run finds the fee already set and does nothing.
 */
@Injectable()
export class ReviewAccountService {
  private readonly env: Env;

  constructor(
    private readonly prisma: PrismaClient,
    private readonly clock: ClockService,
    private readonly audit: AuditService,
    @Inject('ENV') env: Env,
  ) {
    this.env = env;
  }

  /** Whether this number and code are the review path. Used by the SMS route. */
  isReviewAccount(mobile: string): boolean {
    return isReviewAccount(this.env, mobile);
  }

  /**
   * Records the reviewer's sign-in and, on a fresh account, provisions it.
   *
   * Called immediately after a successful sign-in or registration, with the
   * number that just proved itself — never with a body-supplied id, and never on
   * a request that has not passed the OTP step.
   *
   * Returns whether this call was the one that provisioned, which is what the
   * tests assert; callers ignore it.
   */
  async provision(mobile: string): Promise<boolean> {
    if (!this.isReviewAccount(mobile)) {
      return false;
    }

    const now = this.clock.now();
    const bands = reviewAccountBands(this.env);

    const outcome = await this.prisma.$transaction(async (tx) => {
      const user = await tx.user.findUnique({
        where: { mobile },
        select: {
          id: true,
          status: true,
          deletedAt: true,
          identityVerifiedAt: true,
          setupFeePaidAt: true,
          networthCategory: true,
          payments: { select: { id: true }, take: 1 },
        },
      });

      // Verified but not registered yet: the app is about to send them to the
      // registration form, and the next call arrives after `complete`.
      if (user === null) {
        return null;
      }

      // A suspended or deleted row must not be resurrected by an allowlist entry:
      // a number being on the list is not a decision to lift a moderation action.
      const blocked =
        user.deletedAt !== null ||
        user.status === UserStatus.DELETED ||
        user.status === UserStatus.SUSPENDED;

      // Somebody's real account, not an empty review account. See the class note.
      const entitled =
        user.setupFeePaidAt !== null ||
        user.identityVerifiedAt !== null ||
        user.payments.length > 0;

      if (blocked || entitled) {
        return { userId: user.id, provisioned: false };
      }

      // A grant row rather than a bare timestamp. `ADMIN_GRANT` already exists for
      // manual grants, and the admin payment list and reconciliation both read
      // `Payment` — a `0.00` row keeps "entitled without paying" legible instead
      // of looking like revenue that went missing.
      const payment = await tx.payment.create({
        data: {
          userId: user.id,
          provider: 'ADMIN_GRANT',
          purpose: 'SETUP_FEE',
          category: user.networthCategory,
          baseAmount: '0.00',
          gstRate: '0.0000',
          gstAmount: '0.00',
          totalAmount: '0.00',
          currency: 'INR',
          status: 'SUCCESS',
          amountVerifiedAt: now,
          paidAt: now,
          // Unique, so two devices racing the first sign-in cannot both grant.
          idempotencyKey: `review-account:${user.id}`,
        },
        select: { id: true },
      });

      await tx.user.update({
        where: { id: user.id },
        data: {
          status: UserStatus.ACTIVE,
          identityVerifiedAt: now,
          setupFeePaidAt: now,
          setupFeePaymentId: payment.id,
          statusChangedAt: now,
          statusChangeReason: 'REVIEW_ACCOUNT',
        },
      });

      // Marked so it can never be mistaken for a real check: no vendor was
      // called, and the only reference is the reason itself. `update: {}` so a
      // pending manual or DigiLocker row is left as it is rather than rewritten
      // as verified by us.
      await tx.identityVerification.upsert({
        where: { userId: user.id },
        update: {},
        create: {
          userId: user.id,
          provider: 'DIGILOCKER',
          vendor: 'CASHFREE',
          status: 'VERIFIED',
          verifiedAt: now,
          providerReference: 'REVIEW_ACCOUNT',
        },
      });

      // Only created when missing: a reviewer who filled in their own profile
      // should keep it on the next sign-in.
      await tx.profile.upsert({
        where: { userId: user.id },
        update: {},
        create: {
          userId: user.id,
          ...REVIEW_PROFILE,
          status: 'APPROVED',
          visibility: 'ACTIVE',
          approvedAt: now,
        },
      });

      // Both flags set, because the band rows below are a deliberate choice and
      // `false` would mean "never saved" — which the preference screen reports
      // differently and discovery falls back to the own-band default for.
      await tx.partnerPreference.upsert({
        where: { userId: user.id },
        update: {},
        create: {
          userId: user.id,
          gender: 'ANY',
          discoveryConfigured: true,
          visibilityConfigured: true,
        },
      });

      // Both directions. `discoveryCategories` is what the feed searches; without
      // it the reviewer's scope resolves to "nobody" and every screen is empty.
      // `visibilityCategories` is the acceptance half of the two-way rule, so the
      // reviewer's own profile can be found by the seeded members too.
      await tx.userDiscoveryCategory.createMany({
        data: bands.map((category) => ({ userId: user.id, category })),
        skipDuplicates: true,
      });
      await tx.userVisibilityCategory.createMany({
        data: bands.map((category) => ({ userId: user.id, category })),
        skipDuplicates: true,
      });

      return { userId: user.id, provisioned: true };
    });

    if (outcome === null) {
      return false;
    }

    // Outside the transaction, matching every other audited grant: the entitlement
    // is committed first, and the audit line names the account, never the number
    // and never the code.
    await this.audit.record({
      action: 'review_account.sign_in',
      resourceType: 'user',
      resourceId: outcome.userId,
      reason: REVIEW_REASON,
    });

    if (outcome.provisioned) {
      await this.audit.record({
        action: 'review_account.provision',
        resourceType: 'user',
        resourceId: outcome.userId,
        newValue: { setup_fee: '0.00', provider: 'ADMIN_GRANT', bands },
        reason: REVIEW_REASON,
      });
    }

    return outcome.provisioned;
  }
}
