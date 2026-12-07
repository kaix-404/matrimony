import { Module } from '@nestjs/common';
import { ClockModule } from '../common/clock/clock.module';
import { PaymentsModule } from '../payments/payments.module';
import { VerificationModule } from '../verification/verification.module';
import { ProviderReconciliationSweeper } from './provider-reconciliation.sweeper';
import { ReconciliationStatusModule } from './reconciliation-status.module';

/**
 * Recovery for webhooks that never arrived.
 *
 * Both services export themselves for other callers already (`PaymentsService`
 * for the unlock guard, `VerificationService` for the admin console), so this
 * module owns nothing but the sweep that drives them. Keeping it separate rather
 * than hanging the timer off either service is what lets one provider being
 * unreachable — Cashfree refusing this host's IPs, say — be visible without
 * disabling the other's recovery.
 *
 * The status module is imported rather than declared so the health report can
 * read the same state without depending on this graph.
 *
 * `ClockModule` is imported explicitly, like the other modules that stamp a
 * record: `ClockService` is global, but naming the dependency is what keeps the
 * sweep and the health reader on the same clock in a test module too.
 */
@Module({
  imports: [ClockModule, PaymentsModule, VerificationModule, ReconciliationStatusModule],
  providers: [ProviderReconciliationSweeper],
})
export class ReconciliationModule {}
