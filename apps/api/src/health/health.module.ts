import { Module } from '@nestjs/common';
import {
  createVerificationGateway,
  VerificationGateway,
} from '../verification/verification.gateway';
import { SmsModule } from '../sms/sms.module';
import { EmailModule } from '../email/email.module';
import { PushModule } from '../push/push.module';
import { PaymentGateway, RazorpayPaymentGateway } from '../payments/payment.gateway';
import { HealthController } from './health.controller';
import { HealthService } from './health.service';
import { ProviderReadinessReporter } from './provider-readiness.reporter';
import { FeatureFlagsModule } from '../common/features/feature-flags.service';
import { ReconciliationStatusModule } from '../reconciliation/reconciliation-status.module';
import { PushBacklogService } from '../notifications/push-backlog.service';
import { AccountRetentionStatusService } from '../moderation/account-retention-status.service';
import { OtpBudgetStatusService } from './otp-budget-status.service';
import type { Env } from '../config/env';

/**
 * Readiness reports whether identity verification and the three delivery
 * providers are configured, which needs those gateways and nothing else.
 *
 * `SmsModule`, `EmailModule` and `PushModule` are leaf modules with no imports of
 * their own, so taking the gateways from them keeps this cheap; the comment below
 * explains why identity verification is built from a factory instead.
 *
 * Importing `VerificationModule` here would also load `AuthModule` and its token
 * factory into every bootstrap, including the rate-limit test that boots a small
 * slice of the app with a deliberately minimal environment. The factory keeps
 * that slice small and still uses one definition of how the vendor is built.
 *
 * `ReconciliationStatusModule` is the same bargain: it is one dependency-free
 * provider holding the sweeper's last run, so this module can report whether
 * reconciliation is working without importing the payments and verification
 * graphs that the sweep itself needs.
 *
 * `PushBacklogService` is registered here rather than by importing
 * `NotificationsModule`, which would drag auth and the FCM gateway into every
 * bootstrap. It reads the queue with the shared Prisma client and the clock, and
 * nothing else. `AccountRetentionStatusService` follows the same rule: one
 * aggregate over `User`, instead of importing the moderation graph (OTP, auth).
 * `OtpBudgetStatusService` is the same bargain for the SMS budget: two counts
 * over `OtpRequest`, rather than pulling `AuthModule` and its token factory into
 * every bootstrap that only wanted to report readiness.
 */
@Module({
  imports: [SmsModule, EmailModule, PushModule, FeatureFlagsModule, ReconciliationStatusModule],
  controllers: [HealthController],
  // `HealthService` is exported so the admin surface can serve the same report
  // behind `system:read`. One implementation, so the public readiness route and
  // the console cannot describe the deployment differently.
  exports: [HealthService],
  providers: [
    HealthService,
    ProviderReadinessReporter,
    PushBacklogService,
    AccountRetentionStatusService,
    OtpBudgetStatusService,
    {
      provide: VerificationGateway,
      inject: ['ENV'],
      useFactory: createVerificationGateway,
    },
    {
      // Built from a factory for the same reason as the verification gateway:
      // importing `PaymentsModule` would drag auth, discovery and notifications
      // into every bootstrap that only wanted to report readiness. This instance
      // exists to answer whether the credentials are present; it never charges.
      provide: PaymentGateway,
      inject: ['ENV'],
      useFactory: (env: Env): PaymentGateway =>
        new RazorpayPaymentGateway(
          env.RAZORPAY_KEY_ID,
          env.RAZORPAY_KEY_SECRET,
          env.RAZORPAY_WEBHOOK_SECRET,
        ),
    },
  ],
})
export class HealthModule {}
