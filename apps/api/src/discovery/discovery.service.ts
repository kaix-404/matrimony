import { Injectable, Logger } from '@nestjs/common';
import { Prisma, PrismaClient, type PhotoType } from '../prisma/prisma-client';
import { ClockService } from '../common/clock/clock.service';
import { StorageService } from '../storage/s3.service';
import { VisibilityPreferenceService } from './visibility-preference.service';
import {
  PartnerPreferenceService,
  meetsCompulsoryFilters,
  partnerPreferenceWhere,
  type ViewerProfileFacts,
} from './partner-preference.service';

/**
 * How many batches one page may span while the mutual compulsory filter removes
 * candidates. Bounded so a member whose ticked filters exclude most profiles
 * cannot turn a page request into a table scan.
 */
const MUTUAL_FILTER_ROUNDS = 4;

/**
 * The fields a discovery card needs, plus the two the mutual filter needs.
 *
 * `userId` is not part of the response — it is how a candidate's own preference
 * row is looked up — and the mapping below stays explicit about the card shape.
 */
const CANDIDATE_SELECT = {
  id: true,
  userId: true,
  photos: {
    // Section 9: only APPROVED photos reach another user.
    where: { status: 'APPROVED' },
    orderBy: { sortOrder: 'asc' },
    take: 6,
    select: {
      id: true,
      objectKey: true,
      widthPx: true,
      heightPx: true,
      isPrimary: true,
      photoType: true,
    },
  },
  user: { select: { networthCategory: true } },
} satisfies Prisma.ProfileSelect;

type CandidateRow = Prisma.ProfileGetPayload<{ select: typeof CANDIDATE_SELECT }>;

/** The viewer's own facts, as a candidate's compulsory filters see them. */
const VIEWER_FACTS_SELECT = {
  gender: true,
  dateOfBirth: true,
  heightCm: true,
  maritalStatus: true,
  religion: true,
  subCaste: true,
  motherTongue: true,
  educationId: true,
  professionId: true,
  country: true,
  state: true,
  city: true,
  physicalStatus: true,
  foodPreference: true,
  drinking: true,
  smoking: true,
  manglikStatus: true,
  employedIn: true,
} satisfies Prisma.ProfileSelect;
import {
  quotePayment,
  type DiscoveryCard,
  type DiscoveryQuery,
  type DiscoveryResponse,
  type PreviewPhoto,
  type UnlockPrice,
} from '@matrimony/shared';

/** Bumped if the cursor's shape ever changes; older tokens then reset paging. */
const CURSOR_PREFIX = 'v1:';

/** The viewer's resolved two-way scope, priced. See `resolveViewerScope`. */
export interface ViewerScope {
  /** The viewer's own band, needed for the acceptance half of the two-way rule. */
  viewerBand: string;
  /** Bands both sides accept, that also have an active price. Empty = nothing. */
  scope: string[];
  /** Active price per band in `scope`. */
  pricing: Record<string, UnlockPrice>;
}

/**
 * Section 12 discovery.
 *
 * The response is deliberately thin — a profile id, approved photos and a price.
 * No name, no contact, no income, no religion (section 12: "Search response must
 * not include locked fields"). That is the security property of this endpoint,
 * so the projection below is explicit rather than spreading a profile and
 * deleting keys: a field added to Profile later must not become visible here by
 * accident.
 *
 * TWO-WAY CATEGORY SCOPE (Visibility_and_Discoverability, 2026-10-03). A
 * candidate is in scope only when both hold:
 *   1. the candidate's own band is in the viewer's effective `discover` list, and
 *   2. the viewer's own band is in the candidate's effective `visible_to` list.
 *
 * Neither half alone is sufficient, and that is the whole change from the old
 * same-category partition. The scope comes only from saved preferences; there is
 * no per-request category, so a client cannot widen its own reach for one call.
 *
 * Rooted on Profile rather than User because the response is per profile, and a
 * User-rooted query would carry a nullable relation that the WHERE clause
 * already guarantees is present.
 */
@Injectable()
export class DiscoveryService {
  private readonly logger = new Logger(DiscoveryService.name);

  constructor(
    private readonly prisma: PrismaClient,
    private readonly storage: StorageService,
    private readonly preferences: VisibilityPreferenceService,
    private readonly partnerPreferences: PartnerPreferenceService,
    private readonly clock: ClockService,
  ) {}

  async search(viewerId: string, query: DiscoveryQuery): Promise<DiscoveryResponse> {
    const { viewerBand, scope, pricing } = await this.resolveViewerScope(viewerId);

    // An empty scope means the user saved "nobody" (i.e. discovery is paused) or
    // no candidate band accepts the viewer. Answering here keeps that from
    // looking like a search that failed, and skips a pointless query on what
    // would otherwise be the hot path.
    if (scope.length === 0) {
      return { items: [], next_cursor: null, applied_categories: [], preference_applied: true };
    }

    const cursor = decodeCursor(query.cursor);
    // The member's own partner preferences narrow what they see, and a
    // candidate's compulsory ones narrow who may see *them* — the ticks are
    // mutual, as the client's reference describes. They remain a filter over the
    // feed rather than a permission: a candidate outside them can still be opened
    // directly by id.
    const partnerPreference = await this.partnerPreferences.get(viewerId);
    // One clock read for the whole request, from the injected clock. Both age
    // filters below become `dateOfBirth` bounds computed from the current UTC
    // year, and a second wall-clock read could straddle midnight on 1 January and
    // evaluate the temporary filter and the saved preference in different years.
    // Injecting the clock also means the boundary itself can be tested rather
    // than only showing up in whichever run happens to be awake for it.
    const now = this.clock.now();
    // One rule: the member's ticked preferences filter, and nothing else does.
    // Rows saved before the ticks existed were backfilled with a tick on every
    // answer they had, so no feed silently widened when the rule arrived.
    const where: Prisma.ProfileWhereInput = {
      ...this.candidateWhere(viewerId, viewerBand, scope),
      ...partnerPreferenceWhere(partnerPreference.preference, now),
      ...this.temporaryFilter(query, now),
    };

    // A candidate's own compulsory filters can remove a row the query already
    // returned, so the page is refilled from the last raw row. Bounded: four
    // rounds of `limit + 1`, after which a short page is served rather than a
    // request that scans the whole table.
    const collected: CandidateRow[] = [];
    let after = cursor?.id;
    for (let round = 0; round < MUTUAL_FILTER_ROUNDS; round += 1) {
      const batch = await this.prisma.profile.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: query.limit + 1,
        ...(after ? { cursor: { id: after }, skip: 1 } : {}),
        select: CANDIDATE_SELECT,
      });
      if (batch.length === 0) break;

      const allowed = await this.acceptedByCandidates(viewerId, batch, now);
      for (const row of batch) {
        if (allowed.has(row.id)) collected.push(row);
      }

      after = batch[batch.length - 1]?.id;
      // A short batch is the end of the table, whatever was filtered out of it.
      if (batch.length <= query.limit) break;
    }

    // One row past the page is the has-more probe, not part of the response.
    const page = collected.slice(0, query.limit);
    const hasMore = collected.length > query.limit;

    const built = await Promise.all(
      page.map(async (row): Promise<DiscoveryCard | null> => {
        // Unreachable: every row's band is in `scope`, which was filtered to
        // priced bands. Guarded rather than asserted so a future scope change
        // degrades to a shorter page instead of emitting an invalid card.
        const price = pricing[row.user.networthCategory];
        if (!price) {
          this.logger.error(
            `No active pricing for ${row.user.networthCategory}; omitted ${row.id} from discovery`,
          );
          return null;
        }

        return {
          profile_id: row.id,
          photos: await this.previewPhotos(row.photos),
          profile_locked: true as const,
          // Priced by the TARGET's band (2026-10-03), not the viewer's. Under
          // two-way discovery the two differ as a matter of course, and quoting
          // the viewer their own rate would make the price depend on who looked.
          unlock_price: price,
        };
      }),
    );

    const items = built.filter((card): card is DiscoveryCard => card !== null);
    // Keyed off the last *served* row, not the last row fetched. The extra probe
    // row is not part of the page, so cursoring off it would skip one item on
    // every subsequent page.
    const last = page.at(-1);

    return {
      items,
      next_cursor: hasMore && last ? encodeCursor(last.id) : null,
      applied_categories: scope,
      // Always true, not an echo of the request flag. Scope above is computed from
      // the saved preference and cannot be widened per request, so preferences
      // were applied whatever the client sent. Echoing the flag back would let
      // `use_saved_preference=false` produce a response claiming preferences were
      // ignored while every returned card had in fact been filtered by them.
      preference_applied: true,
    };
  }

  /**
   * Which of these candidates' compulsory filters the viewer passes.
   *
   * The client's reference makes the ticks mutual: "your profile will not be
   * shown to matches who do not fit your 'Compulsory' filters". The forward
   * direction is one SQL predicate; this one is per candidate, because it asks
   * whether *this viewer's* profile satisfies *their* saved answers, which no
   * single query over candidate profiles can express.
   */
  private async acceptedByCandidates(
    viewerId: string,
    rows: CandidateRow[],
    now: Date,
  ): Promise<Set<string>> {
    const allowed = new Set(rows.map((row) => row.id));
    if (rows.length === 0) return allowed;

    const filters = await this.partnerPreferences.compulsoryFiltersFor(
      rows.map((row) => row.userId),
    );
    if (filters.size === 0) return allowed;

    const viewer = await this.prisma.profile.findUnique({
      where: { userId: viewerId },
      select: VIEWER_FACTS_SELECT,
    });
    // No profile means no feed to filter either; leaving the page alone keeps one
    // missing row from silently emptying it.
    if (viewer === null) return allowed;

    const facts: ViewerProfileFacts = viewer;
    for (const row of rows) {
      const preference = filters.get(row.userId);
      if (preference === undefined) continue;
      if (!meetsCompulsoryFilters(preference, facts, now)) allowed.delete(row.id);
    }

    return allowed;
  }

  /**
   * The viewer's two-way scope, priced, shared by discovery and recommendations.
   *
   * Both endpoints must apply the identical eligibility and visibility rule, so
   * they resolve it here rather than each restating it — a rule expressed twice
   * is a rule that can drift. Returns the viewer's own band (needed for the
   * acceptance half of the two-way check) and only bands that have a price,
   * since a band that cannot be quoted cannot be served.
   */
  async resolveViewerScope(viewerId: string): Promise<ViewerScope> {
    const discover = await this.preferences.effectiveDiscoveryCategories(viewerId);

    // Empty effective list = the user saved "nobody". No candidate is in scope.
    if (discover.length === 0) {
      return { viewerBand: '', scope: [], pricing: {} };
    }

    const viewer = await this.prisma.user.findUniqueOrThrow({
      where: { id: viewerId },
      select: { networthCategory: true },
    });

    const accepted = await this.bandsThatAcceptViewer(discover, viewerId, viewer.networthCategory);

    // A band that cannot be priced is not searchable: a card without a quote
    // cannot be rendered, and returning the band in `applied_categories` while
    // omitting its users would claim coverage the response does not have.
    const pricing = await this.pricingFor(accepted);
    const scope = accepted.filter((band) => pricing[band] !== undefined);

    return { viewerBand: viewer.networthCategory, scope, pricing };
  }

  /**
   * The shared candidate predicate: eligibility, two-way acceptance and blocks.
   *
   * The one definition of "is a discoverable candidate for this viewer". Both
   * discovery and recommendations spread it and then add their own filters, so
   * a recommendation can never surface a profile the viewer could not discover.
   */
  candidateWhere(viewerId: string, viewerBand: string, scope: string[]): Prisma.ProfileWhereInput {
    return {
      status: 'APPROVED',
      // Section 21/36: a paused or deleted profile stays private.
      visibility: 'ACTIVE',
      deletedAt: null,
      user: {
        is: {
          id: { not: viewerId },
          networthCategory: { in: scope },
          // Eligibility. Paid and active, plus not deleted or anonymised — a
          // suspended or purged account is never browsable.
          //
          // Identity verification is deliberately absent: an administrator's
          // approval of the profile is the review that matters, and requiring a
          // DigiLocker pass on top of it locked out every member whose check
          // could not complete. The profile still has to be APPROVED above, so
          // this does not make unreviewed profiles discoverable.
          status: 'ACTIVE',
          setupFeePaidAt: { not: null },
          isAnonymised: false,
          deletedAt: null,
          // Section 12: a block hides the pair in both directions. `none`
          // rather than a join, so a duplicate row cannot resurface a blocked
          // user through the join.
          blocksInitiated: { none: { blockedId: viewerId } },
          blockedBy: { none: { blockerId: viewerId } },
          // Two-way acceptance, evaluated per candidate and not per band.
          // `scope` only records which bands contain at least one user who
          // accepts the viewer, so filtering on the band alone would also
          // return same-band users who have explicitly opted this viewer out:
          // one accepting stranger in a band was enough to expose every
          // rejecting member of it.
          OR: [
            // Explicitly opted in to the viewer's band.
            { visibilityCategories: { some: { category: viewerBand } } },
            // Never configured, so the default applies: their own band.
            {
              networthCategory: viewerBand,
              OR: [
                { partnerPreference: { is: { visibilityConfigured: false } } },
                { partnerPreference: { is: null } },
              ],
            },
          ],
        },
      },
    };
  }

  /**
   * The bands from `discover` in which at least one user accepts this viewer.
   *
   * A candidate accepts the viewer when either they saved a `visible_to` list
   * containing the viewer's band, or they never configured one — in which case
   * their effective list is their own band, the default.
   *
   * Computed as a set of bands rather than by filtering candidates directly,
   * so `applied_categories` describes the real scope and a client can tell
   * "nobody in that band accepts you" from "you cannot see that band".
   */
  private async bandsThatAcceptViewer(
    discover: string[],
    viewerId: string,
    viewerBand: string,
  ): Promise<string[]> {
    const rows = await this.prisma.user.findMany({
      where: {
        // The viewer is excluded: their own row always satisfies the acceptance
        // predicate (they have not opted anyone in), and counting it would report
        // their own band as searched when no other profile in it accepts them.
        id: { not: viewerId },
        networthCategory: { in: discover },
        OR: [
          // Explicit opt-in to the viewer's band.
          { visibilityCategories: { some: { category: viewerBand } } },
          // Never configured: the default is their own band, so this only
          // qualifies the viewer's own band.
          {
            networthCategory: viewerBand,
            OR: [
              { partnerPreference: { is: { visibilityConfigured: false } } },
              { partnerPreference: { is: null } },
            ],
          },
        ],
      },
      select: { networthCategory: true },
      distinct: ['networthCategory'],
    });

    const accepting = new Set(rows.map((r) => r.networthCategory));
    return discover.filter((band) => accepting.has(band));
  }

  /**
   * Temporary filters narrow the result set and are never persisted.
   *
   * Section 10: "Temporary filters can be applied without overwriting saved
   * preferences." Every field here is ANDed with the category scope rather than
   * ORed, so a filter can only ever remove candidates.
   */
  private temporaryFilter(query: DiscoveryQuery, now: Date): Prisma.ProfileWhereInput {
    const filters = query.filters;
    if (!filters) return {};

    const where: Prisma.ProfileWhereInput = {};

    if (filters.city !== undefined) {
      where.city = { equals: filters.city, mode: 'insensitive' };
    }
    if (filters.state !== undefined) {
      where.state = { equals: filters.state, mode: 'insensitive' };
    }
    if (filters.education !== undefined) {
      where.educationValue = { is: { value: { equals: filters.education } } };
    }
    if (filters.profession !== undefined) {
      where.professionValue = { is: { value: { equals: filters.profession } } };
    }
    if (filters.height_min_cm !== undefined || filters.height_max_cm !== undefined) {
      where.heightCm = {
        ...(filters.height_min_cm !== undefined ? { gte: filters.height_min_cm } : {}),
        ...(filters.height_max_cm !== undefined ? { lte: filters.height_max_cm } : {}),
      };
    }
    if (filters.verified_photos_only === true) {
      where.photos = { some: { status: 'APPROVED' } };
    }

    // Age is bounded as a date range in the database rather than computed in
    // application code, so it can use the (gender, dateOfBirth) index. Years are
    // inclusive at both ends, and come from the request's single clock read
    // rather than a fresh `new Date()`: the bound is a UTC year, so a per-call
    // read is the one way this filter could shift under a request at New Year.
    if (filters.age_min !== undefined || filters.age_max !== undefined) {
      const thisYear = now.getUTCFullYear();
      where.dateOfBirth = {
        ...(filters.age_max !== undefined
          ? { gte: new Date(Date.UTC(thisYear - filters.age_max, 0, 1)) }
          : {}),
        ...(filters.age_min !== undefined
          ? { lte: new Date(Date.UTC(thisYear - filters.age_min, 11, 31)) }
          : {}),
      };
    }

    return where;
  }

  /**
   * The currently active price per band (section 29).
   *
   * One query for the distinct bands, not one per row: a page spans several
   * bands under two-way discovery, and an N+1 here would be the most expensive
   * part of the request.
   *
   * Only rows with `effectiveTo IS NULL` are current — a price change closes the
   * old row and opens a new one, so historical payments keep their amount.
   */
  private async pricingFor(categories: string[]): Promise<Record<string, UnlockPrice>> {
    const distinct = [...new Set(categories)];
    if (distinct.length === 0) return {};

    const rows = await this.prisma.pricingConfig.findMany({
      where: { category: { in: distinct }, effectiveTo: null },
      select: { category: true, baseAmount: true, gstRate: true },
      orderBy: { effectiveFrom: 'desc' },
    });

    const out: Record<string, UnlockPrice> = {};
    for (const row of rows) {
      // effectiveFrom desc puts the newest first; the guard keeps a duplicate
      // from overwriting the current price.
      if (out[row.category]) continue;

      // gstRate is stored as a fraction (0.1800) and quotePayment takes a
      // percent, so it is converted here rather than in the shared helper —
      // every other caller has a percent.
      const quote = quotePayment(row.baseAmount, row.gstRate.mul(100));
      out[row.category] = {
        base_amount: quote.baseAmount,
        gst_rate: quote.gstRate,
        gst_amount: quote.gstAmount,
        total_amount: quote.totalAmount,
        currency: quote.currency,
      };
    }

    return out;
  }

  /**
   * Presigned URLs for the approved photos.
   *
   * Minted per request (section 41) and capped at the six the card contract
   * allows. A signing failure degrades to an omitted photo rather than failing
   * the page — one unreadable object should not hide an otherwise valid profile.
   */
  async previewPhotos(
    photos: {
      id: string;
      objectKey: string;
      widthPx: number;
      heightPx: number;
      isPrimary: boolean;
      photoType: PhotoType;
    }[],
  ): Promise<PreviewPhoto[]> {
    const signed = await Promise.all(
      photos.map(async (photo) => ({
        photo_id: photo.id,
        url: await this.storage.presignDownload(photo.objectKey).catch(() => null),
        width_px: photo.widthPx,
        height_px: photo.heightPx,
        is_primary: photo.isPrimary,
        photo_type: photo.photoType as 'SINGLE' | 'FAMILY',
      })),
    );

    return signed.filter((photo) => photo.url !== null) as PreviewPhoto[];
  }
}

/**
 * The cursor is the last profile id of the page.
 *
 * Keyset pagination on the primary key, not an OFFSET: an offset skips or
 * repeats profiles whenever a registration lands mid-scroll, which on a feed
 * that pages continuously is the common case rather than an edge case.
 */
function encodeCursor(id: string): string {
  return Buffer.from(`${CURSOR_PREFIX}${id}`, 'utf8').toString('base64url');
}

/**
 * A cursor that does not decode to a well-formed token starts from the beginning
 * rather than erroring.
 *
 * base64 decoding is lenient and never throws, so garbage would otherwise become
 * a plausible-looking id that silently yields an empty page. The user-visible
 * result of rejecting the token outright is the same empty screen, and the first
 * page is strictly more useful than an error the client cannot act on.
 *
 * The version prefix also lets the shape change later without old cursors
 * resolving to a different profile's id.
 */
function decodeCursor(raw: string | undefined): { id: string } | null {
  if (!raw) return null;

  try {
    const decoded = Buffer.from(raw, 'base64url').toString('utf8');
    if (!decoded.startsWith(CURSOR_PREFIX)) return null;

    const id = decoded.slice(CURSOR_PREFIX.length);
    // cuid() output. Validating the shape means a truncated or foreign token is
    // rejected rather than sent to the database as an id.
    return /^[a-z0-9]{20,32}$/i.test(id) ? { id } : null;
  } catch {
    return null;
  }
}
