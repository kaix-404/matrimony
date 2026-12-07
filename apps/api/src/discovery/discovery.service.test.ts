import { Test } from '@nestjs/testing';
import { ClockService, FrozenClock } from '../common/clock/clock.service';
import { PrismaClient } from '../prisma/prisma-client';
import { StorageService } from '../storage/s3.service';
import { DiscoveryService } from './discovery.service';
import { VisibilityPreferenceService } from './visibility-preference.service';
import { PartnerPreferenceService } from './partner-preference.service';
import type { DiscoveryQuery } from '@matrimony/shared';
import Decimal from 'decimal.js';

/**
 * A seeded user. `visibilityConfigured` is what the DB stores on the flag row;
 * `null` means there is no PartnerPreference row at all, which is the state the
 * own-band default is defined against.
 */
type SeedUser = {
  id: string;
  band: string;
  status: 'ACTIVE' | 'SUSPENDED';
  identityVerified: boolean;
  setupFeePaid: boolean;
  anonymised: boolean;
  deleted: boolean;
  visibilityConfigured: boolean | null;
  visibleTo: string[];
};

type SeedProfile = {
  id: string;
  userId: string;
  status: 'APPROVED' | 'DRAFT' | 'SUSPENDED';
  visibility: 'ACTIVE' | 'PAUSED';
  deleted: boolean;
  createdAt: Date;
  /** The attributes a saved partner preference can filter on. */
  gender?: string;
  dateOfBirth?: Date;
  heightCm?: number | null;
  maritalStatus?: string | null;
  religion?: string | null;
  motherTongue?: string | null;
  country?: string | null;
  state?: string | null;
  city?: string | null;
  photos: {
    id: string;
    objectKey: string;
    widthPx: number;
    heightPx: number;
    isPrimary: boolean;
    photoType: 'SINGLE' | 'FAMILY';
    status: 'APPROVED' | 'PENDING_REVIEW';
    sortOrder: number;
  }[];
};

/**
 * Deliberately throws on a predicate shape it does not recognise.
 *
 * A double that quietly ignored an unmodelled `where` would let a security gate
 * be deleted from the query and the tests would still pass — which is the exact
 * failure this suite is meant to catch.
 */
class FakePrisma {
  users: SeedUser[] = [];
  profiles: SeedProfile[] = [];
  blockedPairs = new Set<string>();
  pricing: { category: string; baseAmount: unknown; gstRate: unknown }[] = [];
  /** The last `where` handed to the candidate query, for structural assertions. */
  lastProfileWhere: unknown = null;
  profileFindManyCalls = 0;
  /** Preference rows of candidates, keyed by user id, for the mutual filter. */
  candidatePreferences: Record<string, Record<string, unknown>> = {};
  /** The viewer's own profile, as a candidate's compulsory filters see it. */
  viewerFacts: Record<string, unknown> | null = {
    gender: 'MALE',
    dateOfBirth: new Date('1992-06-01T00:00:00Z'),
    heightCm: 170,
    maritalStatus: 'NEVER_MARRIED',
    religion: 'Hindu',
    subCaste: null,
    motherTongue: null,
    educationId: null,
    professionId: null,
    country: 'IN',
    state: null,
    city: null,
    physicalStatus: null,
    foodPreference: null,
    drinking: null,
    smoking: null,
    manglikStatus: null,
    employedIn: null,
  };

  user = {
    findUniqueOrThrow: async ({ where }: { where: { id: string } }) => {
      const row = this.users.find((u) => u.id === where.id);
      if (!row) throw new Error(`no user ${where.id}`);
      return { networthCategory: row.band };
    },
    findMany: async ({
      where,
      distinct,
    }: {
      where: Record<string, unknown>;
      distinct?: string[];
    }) => {
      const matched = this.users.filter((u) => matchesUser(u, where, this));
      if (!distinct?.includes('networthCategory')) return matched.map(toUserSelect);

      const seen = new Set<string>();
      return matched
        .filter((u) => (seen.has(u.band) ? false : (seen.add(u.band), true)))
        .map((u) => ({ networthCategory: u.band }));
    },
  };

  profile = {
    findMany: async (args: {
      where: Record<string, unknown>;
      orderBy: { createdAt: string }[];
      take: number;
      cursor?: { id: string };
      skip?: number;
    }) => {
      this.lastProfileWhere = args.where;
      this.profileFindManyCalls += 1;

      let rows = this.profiles.filter((p) => matchesProfile(p, args.where, this));

      // createdAt desc, then id desc — the same order the service requests.
      rows = [...rows].sort((a, b) => {
        const byDate = b.createdAt.getTime() - a.createdAt.getTime();
        return byDate !== 0 ? byDate : b.id.localeCompare(a.id);
      });

      if (args.cursor) {
        const at = rows.findIndex((p) => p.id === args.cursor!.id);
        rows = at >= 0 ? rows.slice(at + (args.skip ?? 0)) : [];
      }

      return rows.slice(0, args.take).map((p) => ({
        id: p.id,
        // Not part of a card; the mutual compulsory filter looks up a
        // candidate's own preference row by it.
        userId: p.userId,
        photos: p.photos
          .filter((photo) => photo.status === 'APPROVED')
          .sort((a, b) => a.sortOrder - b.sortOrder)
          .slice(0, 6)
          .map((photo) => ({
            id: photo.id,
            objectKey: photo.objectKey,
            widthPx: photo.widthPx,
            heightPx: photo.heightPx,
            isPrimary: photo.isPrimary,
            photoType: photo.photoType,
          })),
        user: {
          networthCategory: this.users.find((u) => u.id === p.userId)!.band satisfies string,
        },
      }));
    },

    /** The viewer's own facts, read only when a candidate has ticked filters. */
    findUnique: async ({ where }: { where: { userId: string } }) => {
      if (where.userId !== 'viewer') {
        throw new Error(`double has no profile facts for ${where.userId}`);
      }
      return this.viewerFacts;
    },
  };

  /** The viewer's saved partner preference, or null when never saved. */
  partnerPreferenceRow: Record<string, unknown> | null = null;

  partnerPreference = {
    findUnique: async ({ where }: { where: { userId: string } }) => {
      if (where.userId !== 'viewer') {
        throw new Error(
          `double only has a preference row for the viewer, asked for ${where.userId}`,
        );
      }
      if (this.partnerPreferenceRow === null) return null;
      return { ...this.partnerPreferenceRow, updatedAt: new Date('2026-01-01T00:00:00Z') };
    },

    /** Several candidates' rows at once, which is how the mutual filter reads. */
    findMany: async ({
      where,
    }: {
      where: { userId: { in: string[] }; compulsoryFilters?: { isEmpty?: boolean } };
    }) => {
      return where.userId.in
        .map((userId) => ({
          ...EMPTY_CANDIDATE_PREFERENCE,
          ...this.candidatePreferences[userId],
          userId,
        }))
        .filter((row) => {
          if (where.compulsoryFilters?.isEmpty === false) {
            return (row.compulsoryFilters as string[]).length > 0;
          }
          return true;
        });
    },
  };

  pricingConfig = {
    findMany: async ({ where }: { where: { category: { in: string[] }; effectiveTo: null } }) => {
      if (where.effectiveTo !== null) {
        throw new Error('double only models current pricing; unexpected effectiveTo filter');
      }
      return this.pricing
        .filter((row) => where.category.in.includes(row.category))
        .map((row) => ({
          category: row.category,
          baseAmount: row.baseAmount,
          gstRate: row.gstRate,
        }));
    },
  };
}

/**
 * A cuid-shaped profile id.
 *
 * The service validates the cursor's decoded id against the cuid shape, so the
 * fixtures have to be realistic — an id like `p-a` would be rejected as garbage
 * and the paging tests would pass without ever exercising a real cursor.
 */
const pid = (key: string): string => `ck${key.padEnd(22, '0')}`;

/** A candidate preference row with nothing set, in the columns' own names. */
const EMPTY_CANDIDATE_PREFERENCE = {
  gender: 'ANY',
  ageMin: null,
  ageMax: null,
  heightMinCm: null,
  heightMaxCm: null,
  maritalStatus: null,
  religion: null,
  subCaste: null,
  educationId: null,
  professionId: null,
  motherTongue: null,
  preferredCountry: null,
  preferredState: null,
  preferredCity: null,
  physicalStatus: [],
  eatingHabits: [],
  drinkingHabits: [],
  smokingHabits: [],
  kujaDosham: [],
  employedIn: [],
  annualIncomeBands: [],
  compulsoryFilters: [],
  updatedAt: new Date('2026-01-01T00:00:00Z'),
};

/**
 * Real Decimal values, not a stand-in.
 *
 * `quotePayment` does half-up rounding at a fixed scale, and a hand-rolled
 * double would be the obvious place for that rounding to be faked into passing.
 * The test asserts ₹99 → ₹116.82, so the arithmetic has to be the real one.
 */
const dec = (value: number) => new Decimal(value);

function toUserSelect(u: SeedUser) {
  return { networthCategory: u.band };
}

/** Predicate evaluator for the shapes the service actually issues. */
function matchesUser(u: SeedUser, where: Record<string, unknown>, storeRef: FakePrisma): boolean {
  if (where['networthCategory']) {
    const band = where['networthCategory'];
    // Scalar form (`networthCategory: viewerBand`) and set form (`{ in }`) are
    // both issued: the scope uses `in`, the never-configured branch uses a
    // scalar. Handling only the set form would make that branch match every
    // band and silently invert the two-way rule.
    if (typeof band === 'string') {
      if (band !== u.band) return false;
    } else if ((band as { in?: string[] }).in) {
      if (!(band as { in: string[] }).in.includes(u.band)) return false;
    }
  }

  const or = where['OR'] as Record<string, unknown>[] | undefined;
  if (or && !or.some((branch) => matchesUser(u, branch, storeRef))) return false;

  const vis = where['visibilityCategories'] as { some: { category: string } } | undefined;
  if (vis && !u.visibleTo.includes(vis.some.category)) return false;

  const pref = where['partnerPreference'] as
    { is: { visibilityConfigured?: boolean } | null } | undefined;
  if (pref) {
    // `is: null` asserts the row is ABSENT, which is the state the own-band
    // default is defined against. Reading it as "no filter" would match every
    // user and quietly defeat the two-way rule.
    if (pref.is === null) {
      if (u.visibilityConfigured !== null) return false;
    } else {
      const want = pref.is?.visibilityConfigured;
      if (want !== undefined && (u.visibilityConfigured ?? false) !== want) return false;
    }
  }

  if (where['id'] && (where['id'] as { not: string }).not === u.id) return false;
  if (where['status'] !== undefined && where['status'] !== u.status) return false;
  if (where['identityVerifiedAt'] !== undefined && !u.identityVerified) return false;
  if (where['setupFeePaidAt'] !== undefined && !u.setupFeePaid) return false;
  if (where['isAnonymised'] === false && u.anonymised) return false;
  if (where['deletedAt'] === null && u.deleted) return false;

  const blocks = where['blocksInitiated'] as { none: { blockedId: string } } | undefined;
  if (blocks && storeRef.blockedPairs.has(pairKey(u.id, blocks.none.blockedId))) return false;
  const blockedBy = where['blockedBy'] as { none: { blockerId: string } } | undefined;
  if (blockedBy && storeRef.blockedPairs.has(pairKey(blockedBy.none.blockerId, u.id))) return false;

  throwOnUnmodelled(where, [
    'networthCategory',
    'OR',
    'visibilityCategories',
    'partnerPreference',
    'id',
    'status',
    'identityVerifiedAt',
    'setupFeePaidAt',
    'isAnonymised',
    'deletedAt',
    'blocksInitiated',
    'blockedBy',
  ]);
  return true;
}

function pairKey(a: string, b: string): string {
  return `${a}>${b}`;
}

function matchesProfile(
  p: SeedProfile,
  where: Record<string, unknown>,
  store: FakePrisma,
): boolean {
  if (where['status'] !== undefined && where['status'] !== p.status) return false;
  if (where['visibility'] !== undefined && where['visibility'] !== p.visibility) return false;
  if (where['deletedAt'] === null && p.deleted) return false;

  const userWhere = where['user'] as { is: Record<string, unknown> } | undefined;
  if (!userWhere) throw new Error('double requires a user relation predicate');

  // Partner-preference predicates, evaluated per candidate. An absent value on
  // the candidate fails the predicate: a member who asked for Hindu profiles has
  // not asked to be shown profiles whose religion is unknown.
  const eq = (actual: unknown, expected: unknown): boolean =>
    typeof expected === 'object' && expected !== null && 'equals' in expected
      ? String(actual ?? '').toLowerCase() ===
        String((expected as { equals: unknown }).equals ?? '').toLowerCase()
      : actual === expected;

  for (const key of [
    'gender',
    'maritalStatus',
    'religion',
    'motherTongue',
    'country',
    'state',
    'city',
  ]) {
    if (where[key] === undefined) continue;
    if (p[key as keyof SeedProfile] === undefined || p[key as keyof SeedProfile] === null) {
      return false;
    }
    if (!eq(p[key as keyof SeedProfile], where[key])) return false;
  }

  if (where['heightCm'] !== undefined) {
    const range = where['heightCm'] as { gte?: number; lte?: number };
    const height = p.heightCm ?? null;
    if (height === null) return false;
    if (range.gte !== undefined && height < range.gte) return false;
    if (range.lte !== undefined && height > range.lte) return false;
  }

  if (where['dateOfBirth'] !== undefined) {
    const range = where['dateOfBirth'] as { gte?: Date; lte?: Date };
    const dob = p.dateOfBirth;
    if (dob === undefined) return false;
    if (range.gte !== undefined && dob.getTime() < range.gte.getTime()) return false;
    if (range.lte !== undefined && dob.getTime() > range.lte.getTime()) return false;
  }

  const owner = store.users.find((u) => u.id === p.userId)!;
  if (owner.id !== userWhere.is['id'] && (userWhere.is['id'] as { not: string }).not === owner.id) {
    return false;
  }
  return matchesUser(owner, userWhere.is, store);
}

/** Fails loudly if the service grows a predicate the double does not model. */
function throwOnUnmodelled(where: Record<string, unknown>, known: string[]): void {
  for (const key of Object.keys(where)) {
    if (!known.includes(key)) {
      throw new Error(`FakePrisma does not model predicate "${key}" — extend the double.`);
    }
  }
}

describe('DiscoveryService', () => {
  let prisma: FakePrisma;
  let service: DiscoveryService;
  let preferences: { effectiveDiscoveryCategories: jest.Mock };
  let clock: FrozenClock;

  const query = (over: Partial<DiscoveryQuery> = {}): DiscoveryQuery => ({
    limit: 20,
    use_saved_preference: true,
    sort: 'NEWEST_THEN_CLOSEST',
    ...over,
  });

  beforeEach(async () => {
    prisma = new FakePrisma();
    preferences = { effectiveDiscoveryCategories: jest.fn() };
    // Age bounds are UTC-year date ranges, so the year they land in is the
    // clock's. Fixed here rather than read from the machine: a suite that reads
    // the wall clock answers differently on 1 January.
    clock = new FrozenClock(new Date('2026-06-01T12:00:00Z'));

    const moduleRef = await Test.createTestingModule({
      providers: [
        DiscoveryService,
        { provide: PrismaClient, useValue: prisma },
        {
          provide: StorageService,
          useValue: {
            presignDownload: jest.fn(async (key: string) => `https://cdn.test/${key}?sig=x`),
          },
        },
        { provide: VisibilityPreferenceService, useValue: preferences },
        PartnerPreferenceService,
        { provide: ClockService, useValue: clock },
      ],
    }).compile();

    service = moduleRef.get(DiscoveryService);
  });

  /** A user + approved profile that passes every eligibility gate. */
  function seedEligible(
    id: string,
    band: string,
    opts: {
      visibilityConfigured?: boolean | null;
      visibleTo?: string[];
      createdAt?: string;
      photos?: SeedProfile['photos'];
      status?: SeedUser['status'];
      identityVerified?: boolean;
      setupFeePaid?: boolean;
      profile?: Partial<SeedProfile>;
    } = {},
  ) {
    prisma.users.push({
      id,
      band,
      status: opts.status ?? 'ACTIVE',
      identityVerified: opts.identityVerified ?? true,
      setupFeePaid: opts.setupFeePaid ?? true,
      anonymised: false,
      deleted: false,
      visibilityConfigured:
        opts.visibilityConfigured === undefined ? null : opts.visibilityConfigured,
      visibleTo: opts.visibleTo ?? [],
    });

    prisma.profiles.push({
      id: pid(id),
      userId: id,
      status: 'APPROVED',
      visibility: 'ACTIVE',
      deleted: false,
      createdAt: new Date(opts.createdAt ?? '2026-01-01T00:00:00Z'),
      photos: opts.photos ?? [],
      ...opts.profile,
    });
  }

  beforeEach(() => {
    // The viewer is always a row in the database; the service reads their own
    // band before deriving the scope.
    prisma.users.push({
      id: 'viewer',
      band: 'LOW',
      status: 'ACTIVE',
      identityVerified: true,
      setupFeePaid: true,
      anonymised: false,
      deleted: false,
      visibilityConfigured: null,
      visibleTo: [],
    });
    preferences.effectiveDiscoveryCategories.mockResolvedValue([]);
    prisma.pricing = [{ category: 'LOW', baseAmount: dec(99), gstRate: dec(0.18) }];
  });

  describe('an empty saved scope', () => {
    it('returns nothing and skips the database entirely', async () => {
      // The user saved "nobody". Answering here keeps a paused feed from looking
      // like a failed search, and avoids the most expensive query in the path.
      preferences.effectiveDiscoveryCategories.mockResolvedValue([]);
      const result = await service.search('viewer', query());

      expect(result).toEqual({
        items: [],
        next_cursor: null,
        applied_categories: [],
        preference_applied: true,
      });
      expect(prisma.profileFindManyCalls).toBe(0);
    });
  });

  describe('two-way scope', () => {
    beforeEach(() => {
      preferences.effectiveDiscoveryCategories.mockResolvedValue(['LOW', 'HIGH']);
      prisma.pricing = [
        { category: 'LOW', baseAmount: dec(99), gstRate: dec(0.18) },
        { category: 'HIGH', baseAmount: dec(249), gstRate: dec(0.18) },
      ];
    });

    it('includes a band whose members explicitly opted in to the viewer', async () => {
      seedEligible('a', 'HIGH', { visibilityConfigured: true, visibleTo: ['LOW'] });
      preferences.effectiveDiscoveryCategories.mockResolvedValue(['HIGH']);

      const result = await service.search('viewer', query());
      expect(result.applied_categories).toEqual(['HIGH']);
    });

    it('excludes a band whose members never accepted the viewer', async () => {
      // Same discover list, but nobody in HIGH allows LOW. One-sided opt-in is
      // not enough — that is the whole point of the rule.
      seedEligible('a', 'HIGH', { visibilityConfigured: true, visibleTo: ['MID'] });
      seedEligible('b', 'HIGH', { visibilityConfigured: true, visibleTo: ['MID'] });

      const result = await service.search('viewer', query());
      expect(result.applied_categories).toEqual([]);
    });

    it('omits a same-band user who opted out even when the band qualifies', async () => {
      // 'a' accepts LOW, which is what makes HIGH a searched band. 'b' is also
      // HIGH and also eligible, but has explicitly refused LOW. The scope only
      // records that *someone* in the band accepts, so without a per-candidate
      // check 'b' rides in on 'a's consent.
      seedEligible('a', 'HIGH', { visibilityConfigured: true, visibleTo: ['LOW'] });
      seedEligible('b', 'HIGH', { visibilityConfigured: true, visibleTo: ['MID'] });
      preferences.effectiveDiscoveryCategories.mockResolvedValue(['HIGH']);

      const result = await service.search('viewer', query());
      expect(result.applied_categories).toEqual(['HIGH']);
      expect(result.items.map((c) => c.profile_id)).toEqual([pid('a')]);
    });

    it('omits a same-band user who configured an empty visible_to list', async () => {
      // An empty list is a deliberate "nobody", and must not be softened into the
      // own-band default just because another same-band user left theirs unset.
      seedEligible('a', 'HIGH', { visibilityConfigured: true, visibleTo: ['LOW'] });
      seedEligible('b', 'HIGH', { visibilityConfigured: true, visibleTo: [] });
      preferences.effectiveDiscoveryCategories.mockResolvedValue(['HIGH']);

      const result = await service.search('viewer', query());
      expect(result.applied_categories).toEqual(['HIGH']);
      expect(result.items.map((c) => c.profile_id)).toEqual([pid('a')]);
    });

    it('counts a never-configured user as accepting their own band', async () => {
      seedEligible('a', 'LOW');
      const result = await service.search('viewer', query());
      expect(result.applied_categories).toEqual(['LOW']);
    });

    it('does not let a never-configured user widen their own band', async () => {
      // A HIGH user who never set the list is visible only from HIGH. Without
      // the `networthCategory === viewerBand` guard they would accept everyone.
      seedEligible('a', 'HIGH');
      preferences.effectiveDiscoveryCategories.mockResolvedValue(['LOW']);

      const result = await service.search('viewer', query());
      expect(result.applied_categories).toEqual([]);
    });

    it('honours a deliberately empty visible_to list', async () => {
      seedEligible('a', 'LOW', { visibilityConfigured: true, visibleTo: [] });
      const result = await service.search('viewer', query());
      expect(result.applied_categories).toEqual([]);
    });

    it('excludes a band with no active price rather than serving unquotable cards', async () => {
      // A card without a quote cannot be rendered, so reporting the band as
      // searched while omitting its users would claim coverage we do not have.
      seedEligible('a', 'LOW', { visibilityConfigured: true, visibleTo: ['LOW'] });
      seedEligible('b', 'HIGH', { visibilityConfigured: true, visibleTo: ['LOW'] });
      prisma.pricing = [{ category: 'LOW', baseAmount: dec(99), gstRate: dec(0.18) }];

      const result = await service.search('viewer', query());
      expect(result.applied_categories).toEqual(['LOW']);
      expect(result.items.map((c) => c.profile_id)).toEqual([pid('a')]);
    });
  });

  describe('the candidate query', () => {
    beforeEach(() => {
      preferences.effectiveDiscoveryCategories.mockResolvedValue(['LOW']);
    });

    it('restricts the query to the derived scope, not the raw preference list', async () => {
      seedEligible('a', 'LOW');
      await service.search('viewer', query());

      const where = prisma.lastProfileWhere as Record<string, unknown>;
      const user = (where['user'] as { is: Record<string, unknown> }).is;
      expect(user['networthCategory']).toEqual({ in: ['LOW'] });
    });

    it('carries every eligibility gate into the query', async () => {
      // These gates are the difference between a feed and a directory of every
      // registered account, so their presence in the query is asserted directly.
      seedEligible('a', 'LOW');
      await service.search('viewer', query());

      const where = prisma.lastProfileWhere as Record<string, unknown>;
      const user = (where['user'] as { is: Record<string, unknown> }).is;

      expect(where['status']).toBe('APPROVED');
      expect(where['visibility']).toBe('ACTIVE');
      expect(where['deletedAt']).toBeNull();
      expect(user['status']).toBe('ACTIVE');
      // Identity verification is not a gate any more: the profile's APPROVED
      // status above is the review an administrator actually performed.
      expect(user['identityVerifiedAt']).toBeUndefined();
      expect(user['setupFeePaidAt']).toEqual({ not: null });
      expect(user['isAnonymised']).toBe(false);
      expect(user['id']).toEqual({ not: 'viewer' });
      expect(user['blocksInitiated']).toEqual({ none: { blockedId: 'viewer' } });
      expect(user['blockedBy']).toEqual({ none: { blockerId: 'viewer' } });
    });

    it('omits a user who blocked the viewer', async () => {
      seedEligible('a', 'LOW');
      seedEligible('b', 'LOW');
      prisma.blockedPairs.add('b>viewer');

      const result = await service.search('viewer', query());
      expect(result.items.map((c) => c.profile_id)).toEqual([pid('a')]);
    });

    it('omits a user the viewer blocked', async () => {
      seedEligible('a', 'LOW');
      seedEligible('b', 'LOW');
      prisma.blockedPairs.add('viewer>b');

      const result = await service.search('viewer', query());
      expect(result.items.map((c) => c.profile_id)).toEqual([pid('a')]);
    });

    it('omits the viewer themselves', async () => {
      seedEligible('viewer', 'LOW');
      const result = await service.search('viewer', query());
      expect(result.items).toEqual([]);
    });

    it('omits a suspended account', async () => {
      seedEligible('a', 'LOW', { status: 'SUSPENDED' });
      expect((await service.search('viewer', query())).items).toEqual([]);
    });

    it('includes an approved profile whose identity check never passed', async () => {
      // The administrator's approval is the review that matters. Members whose
      // DigiLocker check could not complete used to disappear from every feed
      // even after that approval.
      seedEligible('a', 'LOW', { identityVerified: false });
      expect((await service.search('viewer', query())).items.map((i) => i.profile_id)).toEqual([
        pid('a'),
      ]);
    });

    it('omits an account that has not paid the setup fee', async () => {
      seedEligible('a', 'LOW', { setupFeePaid: false });
      expect((await service.search('viewer', query())).items).toEqual([]);
    });

    it('omits a draft profile', async () => {
      seedEligible('a', 'LOW');
      prisma.profiles[0]!.status = 'DRAFT';
      expect((await service.search('viewer', query())).items).toEqual([]);
    });
  });

  describe('the card', () => {
    beforeEach(() => {
      preferences.effectiveDiscoveryCategories.mockResolvedValue(['LOW']);
    });

    it('sends only the fields the locked profile allows', async () => {
      // Section 12: the search response must not include locked fields. Asserted
      // as an exact key set so a field added to Profile later cannot leak in by
      // spreading the object.
      seedEligible('a', 'LOW');
      const card = (await service.search('viewer', query())).items[0]!;

      expect(Object.keys(card).sort()).toEqual([
        'photos',
        'profile_id',
        'profile_locked',
        'unlock_price',
      ]);
      expect(card.profile_locked).toBe(true);
    });

    it('prices by the target band, not the viewer band', async () => {
      // The two differ as a matter of course under two-way discovery; quoting the
      // viewer their own rate would make the price depend on who was looking.
      prisma.users.push({
        id: 'viewer',
        band: 'LOW',
        status: 'ACTIVE',
        identityVerified: true,
        setupFeePaid: true,
        anonymised: false,
        deleted: false,
        visibilityConfigured: null,
        visibleTo: [],
      });
      preferences.effectiveDiscoveryCategories.mockResolvedValue(['HIGH']);
      prisma.pricing = [
        { category: 'LOW', baseAmount: dec(99), gstRate: dec(0.18) },
        { category: 'HIGH', baseAmount: dec(249), gstRate: dec(0.18) },
      ];
      seedEligible('a', 'HIGH', { visibilityConfigured: true, visibleTo: ['LOW'] });

      const card = (await service.search('viewer', query())).items[0]!;
      expect(card.unlock_price.base_amount).toBe('249.00');
      expect(card.unlock_price.total_amount).toBe('293.82');
    });

    it('adds GST to the base price', async () => {
      seedEligible('a', 'LOW');
      const card = (await service.search('viewer', query())).items[0]!;
      expect(card.unlock_price).toEqual({
        base_amount: '99.00',
        gst_rate: '0.1800',
        gst_amount: '17.82',
        total_amount: '116.82',
        currency: 'INR',
      });
    });

    it('exposes approved photos only', async () => {
      seedEligible('a', 'LOW', {
        photos: [
          {
            id: 'ph1',
            objectKey: 'k1',
            widthPx: 800,
            heightPx: 600,
            isPrimary: true,
            photoType: 'SINGLE',
            status: 'APPROVED',
            sortOrder: 0,
          },
          {
            id: 'ph2',
            objectKey: 'k2',
            widthPx: 800,
            heightPx: 600,
            isPrimary: false,
            photoType: 'FAMILY',
            status: 'PENDING_REVIEW',
            sortOrder: 1,
          },
        ],
      });

      const card = (await service.search('viewer', query())).items[0]!;
      expect(card.photos.map((p) => p.photo_id)).toEqual(['ph1']);
      // The object key is never exposed; only a short-lived signed URL.
      expect(card.photos[0]!.url).toBe('https://cdn.test/k1?sig=x');
      expect(JSON.stringify(card)).not.toContain('objectKey');
    });

    it('drops a photo whose signing fails rather than failing the page', async () => {
      seedEligible('a', 'LOW', {
        photos: [
          {
            id: 'ph1',
            objectKey: 'bad',
            widthPx: 800,
            heightPx: 600,
            isPrimary: true,
            photoType: 'SINGLE',
            status: 'APPROVED',
            sortOrder: 0,
          },
        ],
      });
      const moduleRef = await Test.createTestingModule({
        providers: [
          DiscoveryService,
          { provide: PrismaClient, useValue: prisma },
          {
            provide: StorageService,
            useValue: { presignDownload: jest.fn().mockRejectedValue(new Error('expired key')) },
          },
          { provide: VisibilityPreferenceService, useValue: preferences },
          PartnerPreferenceService,
          { provide: ClockService, useValue: clock },
        ],
      }).compile();

      const result = await moduleRef.get(DiscoveryService).search('viewer', query());
      expect(result.items[0]!.photos).toEqual([]);
    });
  });

  /**
   * Partner preferences narrow the feed.
   *
   * They are a filter, not a permission: every candidate here already passes the
   * eligibility and two-way visibility gates, and the only thing that removes
   * them is the viewer's own saved preference.
   */
  describe('partner preferences', () => {
    beforeEach(() => {
      preferences.effectiveDiscoveryCategories.mockResolvedValue(['LOW']);
      prisma.pricing = [{ category: 'LOW', baseAmount: dec(99), gstRate: dec(0.18) }];
    });

    const both = () => {
      seedEligible('hindu', 'LOW', {
        visibilityConfigured: true,
        visibleTo: ['LOW'],
        profile: {
          religion: 'Hindu',
          gender: 'FEMALE',
          dateOfBirth: new Date('1995-06-01T00:00:00Z'),
        },
      });
      seedEligible('other', 'LOW', {
        visibilityConfigured: true,
        visibleTo: ['LOW'],
        profile: {
          religion: 'Muslim',
          gender: 'FEMALE',
          dateOfBirth: new Date('1990-06-01T00:00:00Z'),
        },
      });
    };

    it('shows everyone when nothing has been saved', async () => {
      both();
      const result = await service.search('viewer', query());
      expect(result.items.map((i) => i.profile_id).sort()).toEqual(
        [pid('hindu'), pid('other')].sort(),
      );
    });

    it('filters on religion, ignoring case', async () => {
      both();
      prisma.partnerPreferenceRow = {
        gender: 'ANY',
        ageMin: null,
        ageMax: null,
        heightMinCm: null,
        heightMaxCm: null,
        maritalStatus: null,
        religion: 'hindu',
        // Ticked, because only ticked preferences filter now.
        compulsoryFilters: ['religion'],
        subCaste: null,
        educationId: null,
        professionId: null,
        motherTongue: null,
        preferredCountry: null,
        preferredState: null,
        preferredCity: null,
        physicalStatus: [],
        eatingHabits: [],
        drinkingHabits: [],
        smokingHabits: [],
        kujaDosham: [],
        employedIn: [],
        annualIncomeBands: [],
      };

      const result = await service.search('viewer', query());
      expect(result.items.map((i) => i.profile_id)).toEqual([pid('hindu')]);
    });

    it('excludes candidates whose field is unset', async () => {
      seedEligible('unknown', 'LOW', {
        visibilityConfigured: true,
        visibleTo: ['LOW'],
        profile: {
          religion: null,
          gender: 'FEMALE',
          dateOfBirth: new Date('1992-01-01T00:00:00Z'),
        },
      });
      prisma.partnerPreferenceRow = {
        gender: 'ANY',
        ageMin: null,
        ageMax: null,
        heightMinCm: null,
        heightMaxCm: null,
        maritalStatus: null,
        religion: 'Hindu',
        subCaste: null,
        educationId: null,
        professionId: null,
        motherTongue: null,
        preferredCountry: null,
        preferredState: null,
        preferredCity: null,
        physicalStatus: [],
        eatingHabits: [],
        drinkingHabits: [],
        smokingHabits: [],
        kujaDosham: [],
        employedIn: [],
        annualIncomeBands: [],
        // Ticked: only ticked preferences filter, so this one has to be.
        compulsoryFilters: ['religion'],
      };

      const result = await service.search('viewer', query());
      expect(result.items).toEqual([]);
    });

    it('leaves an unticked preference stated rather than filtering on it', async () => {
      // The client's rule: only the rows with a "Compulsory" tick remove
      // profiles. Religion is saved here but not ticked, so both candidates stay.
      both();
      prisma.partnerPreferenceRow = {
        gender: 'ANY',
        ageMin: null,
        ageMax: null,
        heightMinCm: null,
        heightMaxCm: null,
        maritalStatus: null,
        religion: 'Hindu',
        subCaste: null,
        educationId: null,
        professionId: null,
        motherTongue: null,
        preferredCountry: null,
        preferredState: null,
        preferredCity: null,
        physicalStatus: [],
        eatingHabits: [],
        drinkingHabits: [],
        smokingHabits: [],
        kujaDosham: [],
        employedIn: [],
        annualIncomeBands: [],
        compulsoryFilters: ['country'],
      };

      const result = await service.search('viewer', query());
      expect(result.items.map((item) => item.profile_id).sort()).toEqual([
        pid('hindu'),
        pid('other'),
      ]);
    });

    it('hides the viewer from a candidate whose compulsory filters they fail', async () => {
      // The client's reference makes the ticks mutual: a member's compulsory
      // filters decide who may appear to them, so this viewer must not turn up in
      // the feed of someone who insisted on a different eating habit.
      both();
      prisma.viewerFacts = { ...prisma.viewerFacts, foodPreference: 'Vegetarian' };
      prisma.candidatePreferences['other'] = {
        eatingHabits: ['Vegan'],
        compulsoryFilters: ['eating'],
      };

      const result = await service.search('viewer', query());
      expect(result.items.map((item) => item.profile_id)).toEqual([pid('hindu')]);
    });

    it("keeps the viewer when the candidate's compulsory filters are unticked", async () => {
      // Same answers, no tick: stated, not enforced — in either direction.
      both();
      prisma.viewerFacts = { ...prisma.viewerFacts, foodPreference: 'Vegetarian' };
      prisma.candidatePreferences['other'] = { eatingHabits: ['Vegan'], compulsoryFilters: [] };

      const result = await service.search('viewer', query());
      expect(result.items.map((item) => item.profile_id).sort()).toEqual([
        pid('hindu'),
        pid('other'),
      ]);
    });

    it('filters on a preference once it is ticked', async () => {
      both();
      prisma.partnerPreferenceRow = {
        gender: 'ANY',
        ageMin: null,
        ageMax: null,
        heightMinCm: null,
        heightMaxCm: null,
        maritalStatus: null,
        religion: 'Hindu',
        subCaste: null,
        educationId: null,
        professionId: null,
        motherTongue: null,
        preferredCountry: null,
        preferredState: null,
        preferredCity: null,
        physicalStatus: [],
        eatingHabits: [],
        drinkingHabits: [],
        smokingHabits: [],
        kujaDosham: [],
        employedIn: [],
        annualIncomeBands: [],
        compulsoryFilters: ['religion'],
      };

      const result = await service.search('viewer', query());
      expect(result.items.map((item) => item.profile_id)).toEqual([pid('hindu')]);
    });
  });

  /**
   * Age bounds are UTC-year date ranges, so the year they land in is the clock's.
   *
   * Read from the wall clock, the same request answers differently a second after
   * midnight on 1 January — a once-a-year boundary that would surface as one
   * unattributable failure in whichever run happened to be awake for it, not as
   * a failing test. Injecting the clock puts the boundary under test.
   */
  describe('age bounds', () => {
    beforeEach(() => {
      preferences.effectiveDiscoveryCategories.mockResolvedValue(['LOW']);
      prisma.pricing = [{ category: 'LOW', baseAmount: dec(99), gstRate: dec(0.18) }];
      // A candidate who accepts the viewer, so the scope is non-empty and the
      // candidate query — the thing carrying the age bounds — actually runs.
      seedEligible('a', 'LOW', { visibilityConfigured: true, visibleTo: ['LOW'] });
    });

    const birthRange = () =>
      (prisma.lastProfileWhere as { dateOfBirth?: { gte?: Date; lte?: Date } }).dateOfBirth;

    it("computes a temporary age filter in the clock's year, not the wall clock's", async () => {
      // Half a minute into 2027. The wall clock would say 2026 and move both ends
      // of the range back a year.
      clock.set('2027-01-01T00:00:30Z');

      await service.search('viewer', query({ filters: { age_min: 18, age_max: 40 } }));

      expect(birthRange()).toEqual({
        gte: new Date(Date.UTC(2027 - 40, 0, 1)),
        lte: new Date(Date.UTC(2027 - 18, 11, 31)),
      });
    });

    it("does the same for a saved preference's ticked age range", async () => {
      clock.set('2027-01-01T00:00:30Z');
      prisma.partnerPreferenceRow = {
        ...EMPTY_CANDIDATE_PREFERENCE,
        ageMin: 25,
        ageMax: 35,
        compulsoryFilters: ['age'],
      };

      await service.search('viewer', query());

      expect(birthRange()).toEqual({
        gte: new Date(Date.UTC(2027 - 35, 0, 1)),
        lte: new Date(Date.UTC(2027 - 25, 11, 31)),
      });
    });
  });

  describe('pagination', () => {
    beforeEach(() => {
      preferences.effectiveDiscoveryCategories.mockResolvedValue(['LOW']);
    });

    it('orders newest first', async () => {
      seedEligible('a', 'LOW', { createdAt: '2026-01-01T00:00:00Z' });
      seedEligible('b', 'LOW', { createdAt: '2026-06-01T00:00:00Z' });

      const result = await service.search('viewer', query());
      expect(result.items.map((c) => c.profile_id)).toEqual([pid('b'), pid('a')]);
    });

    it('returns a cursor only when more rows remain', async () => {
      seedEligible('a', 'LOW');
      seedEligible('b', 'LOW');

      expect((await service.search('viewer', query({ limit: 1 }))).next_cursor).toBeTruthy();
      expect((await service.search('viewer', query({ limit: 20 }))).next_cursor).toBeNull();
    });

    it('resumes after the cursor rather than repeating the last item', async () => {
      seedEligible('a', 'LOW', { createdAt: '2026-01-01T00:00:00Z' });
      seedEligible('b', 'LOW', { createdAt: '2026-06-01T00:00:00Z' });
      seedEligible('c', 'LOW', { createdAt: '2026-09-01T00:00:00Z' });

      const first = await service.search('viewer', query({ limit: 1 }));
      const second = await service.search(
        'viewer',
        query({ limit: 1, cursor: first.next_cursor! }),
      );

      expect(first.items.map((c) => c.profile_id)).toEqual([pid('c')]);
      expect(second.items.map((c) => c.profile_id)).toEqual([pid('b')]);
    });

    it('starts from the beginning on a malformed cursor instead of erroring', async () => {
      // The token is the client's own; rejecting it would show an empty screen
      // where the first page would have worked.
      seedEligible('a', 'LOW');
      const result = await service.search('viewer', query({ cursor: 'not-a-cursor' }));
      expect(result.items.map((c) => c.profile_id)).toEqual([pid('a')]);
    });
  });

  describe('use_saved_preference', () => {
    beforeEach(() => {
      preferences.effectiveDiscoveryCategories.mockResolvedValue(['LOW']);
    });

    it('does not widen the scope when the client sends false', async () => {
      // The per-request category is rejected at the contract precisely so scope
      // cannot be widened for one call. Treating this flag as "ignore my saved
      // preference" would be the same bypass by another name.
      seedEligible('a', 'LOW');

      const optedOut = await service.search('viewer', query({ use_saved_preference: false }));

      expect(optedOut.items.map((c) => c.profile_id)).toEqual([pid('a')]);
      expect(optedOut.applied_categories).toEqual(['LOW']);
    });

    it('still reports preference_applied, because the scope did use it', async () => {
      // Echoing the request flag back would claim preferences were skipped while
      // every returned card had been filtered by them.
      seedEligible('a', 'LOW');

      const result = await service.search('viewer', query({ use_saved_preference: false }));

      expect(result.preference_applied).toBe(true);
    });
  });
});
