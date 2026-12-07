import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { ClockModule } from '../common/clock/clock.module';
import { StorageModule } from '../storage/storage.module';
import { VisibilityPreferenceService } from './visibility-preference.service';
import { VisibilityPreferenceController } from './visibility-preference.controller';
import { PartnerPreferenceService } from './partner-preference.service';
import { PartnerPreferenceController } from './partner-preference.controller';
import { DiscoveryService } from './discovery.service';
import { DiscoveryController } from './discovery.controller';

/**
 * Discovery and the two-way visibility preferences it depends on.
 *
 * Both live in one module because discovery reads the preference resolver
 * directly; splitting them would mean exporting the resolver from one module and
 * importing it into the other for no isolation benefit.
 *
 * `VisibilityPreferenceService` is exported so later phases (unlock ordering,
 * unlock listing) can price a target the same way discovery does, rather than
 * re-deriving the scope. `DiscoveryService` is exported so recommendations reuse
 * the same eligibility/visibility predicate instead of restating it.
 */
@Module({
  // `ClockModule` supplies server time: discovery's age bounds are UTC-year
  // date ranges, so they read the injected clock like every other expiry rule.
  imports: [AuthModule, ClockModule, StorageModule],
  controllers: [VisibilityPreferenceController, PartnerPreferenceController, DiscoveryController],
  providers: [VisibilityPreferenceService, PartnerPreferenceService, DiscoveryService],
  exports: [VisibilityPreferenceService, PartnerPreferenceService, DiscoveryService],
})
export class DiscoveryModule {}
