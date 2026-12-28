import { Test } from '@nestjs/testing';
import Decimal from 'decimal.js';
import { MasterDataService } from './master-data.service';
import { PrismaClient } from '../prisma/prisma-client';

type Row = Record<string, unknown>;

/**
 * Doubles for the master-list store.
 *
 * `findFirst` is given real predicate semantics for `listKey` and `isActive`,
 * because the guarantee under test is precisely that a value is only accepted
 * from its own list and only while active. A double that ignored the predicate
 * would let the service look correct while the rule did not exist.
 */
class FakePrisma {
  lists: Row[] = [
    {
      key: 'EDUCATION',
      label: 'Education',
      isSensitive: false,
      sortOrder: 1,
      values: [
        { id: 'e1', value: 'B.Tech', isActive: true, sortOrder: 1 },
        { id: 'e2', value: 'Retired value', isActive: false, sortOrder: 2 },
      ],
    },
    {
      key: 'PROFESSION',
      label: 'Profession',
      isSensitive: false,
      sortOrder: 2,
      values: [{ id: 'p1', value: 'Engineer', isActive: true, sortOrder: 1 }],
    },
    {
      key: 'COMMUNITY',
      label: 'Community',
      isSensitive: true,
      sortOrder: 4,
      values: [
        { id: 'c1', value: 'Aggarwal', isActive: true, sortOrder: 1, groupLabel: 'Other Sub Cast' },
        { id: 'c2', value: 'Brahmin - Iyer', isActive: true, sortOrder: 2, groupLabel: 'Hindu' },
        { id: 'c3', value: 'Ansari', isActive: true, sortOrder: 3, groupLabel: 'Muslim' },
        { id: 'c4', value: 'Retired', isActive: false, sortOrder: 4, groupLabel: 'Hindu' },
      ],
    },
  ];

  masterList = {
    findMany: async ({
      where,
      select,
    }: {
      where: { key: { in: string[] } };
      select: { values: { where: { isActive: boolean } } };
    }) => {
      // The nested `where` on the relation is applied, because omitting a
      // retired value is the service's job expressed as a query and a double
      // that ignored it would make this test pass for the wrong reason.
      return this.lists
        .filter((l) => where.key.in.includes(l['key'] as string))
        .map((l) => ({
          ...l,
          values: (l['values'] as Row[]).filter(
            (v) => v['isActive'] === select.values.where.isActive,
          ),
        }));
    },
  };

  bands: Row[] = [
    {
      key: 'BELOW_2CR',
      label: 'Net Worth Below 2 Crores',
      description: 'Cheapest band.',
      minInr: null,
      maxInr: 20_000_000n,
      setupFeeAmount: { toFixed: () => '15.00' },
      isDiscoverable: true,
      sortOrder: 1,
      isActive: true,
    },
    {
      key: 'ABOVE_10CR',
      label: 'Net Worth Above 10 Crores',
      description: 'Priciest band.',
      minInr: 100_000_000n,
      maxInr: null,
      setupFeeAmount: { toFixed: () => '15.00' },
      isDiscoverable: true,
      sortOrder: 11,
      isActive: true,
    },
    {
      key: 'PENDING_REVIEW',
      label: 'Under manual review',
      description: 'Awaiting admin review.',
      minInr: null,
      maxInr: null,
      setupFeeAmount: { toFixed: () => '15.00' },
      isDiscoverable: false,
      sortOrder: 99,
      isActive: true,
    },
    {
      key: 'RETIRED_BAND',
      label: 'Retired band',
      description: 'No longer offered.',
      minInr: null,
      maxInr: null,
      setupFeeAmount: { toFixed: () => '15.00' },
      isDiscoverable: true,
      sortOrder: 50,
      isActive: false,
    },
  ];

  netWorthCategoryRef = {
    findMany: async ({ where }: { where: { isActive: boolean } }) =>
      this.bands.filter((b) => b['isActive'] === where.isActive),
  };

  /** Current unlock prices, one row per band. */
  pricingRows: Row[] = [];

  pricingConfig = {
    findMany: async ({ where }: { where: { category: { in: string[] } } }) =>
      this.pricingRows.filter((row) => where.category.in.includes(row['category'] as string)),
  };

  masterListValue = {
    findFirst: async ({ where }: { where: { id: string; listKey: string; isActive: boolean } }) => {
      for (const list of this.lists) {
        if (list['key'] !== where.listKey) continue;
        const value = (list['values'] as Row[]).find((v) => v['id'] === where.id);
        if (!value) continue;
        return where.isActive === false || value['isActive'] === false ? null : value;
      }
      return null;
    },
    findMany: async ({
      where,
    }: {
      where: {
        listKey: string;
        isActive: boolean;
        groupLabel: { in: string[] };
        OR: Array<{ id?: string; value?: { equals: string; mode: string } }>;
      };
    }) => {
      const list = this.lists.find((l) => l['key'] === where.listKey);
      if (!list) return [];
      return (list['values'] as Row[]).filter((row) => {
        if (row['isActive'] !== where.isActive) return false;
        if (!where.groupLabel.in.includes(row['groupLabel'] as string)) return false;
        return where.OR.some((clause) => {
          if (clause.id !== undefined) return row['id'] === clause.id;
          if (clause.value !== undefined) {
            return (row['value'] as string).toLowerCase() === clause.value.equals.toLowerCase();
          }
          return false;
        });
      });
    },
  };
}

describe('MasterDataService', () => {
  let prisma: FakePrisma;
  let service: MasterDataService;

  beforeEach(async () => {
    prisma = new FakePrisma();
    const moduleRef = await Test.createTestingModule({
      providers: [MasterDataService, { provide: PrismaClient, useValue: prisma }],
    }).compile();
    service = moduleRef.get(MasterDataService);
  });

  it('prices every band it offers, and only those', async () => {
    prisma.pricingRows = [
      { category: 'BELOW_2CR', baseAmount: new Decimal('99.00'), gstRate: new Decimal('0.18') },
    ];

    const schedule = await service.pricing();

    // The manual-review bucket and the retired band are not choices, so they are
    // not prices either.
    expect(schedule.bands.map((band) => band.key)).toEqual(['BELOW_2CR', 'ABOVE_10CR']);
    expect(schedule.bands[0]!.unlock_price).toEqual({
      base_amount: '99.00',
      // A fraction, not a percentage — the same form every other money quote uses.
      gst_rate: '0.1800',
      gst_amount: '17.82',
      total_amount: '116.82',
      currency: 'INR',
    });
    // No active price means "not published", which the screen hides; showing 0
    // would advertise a free unlock.
    expect(schedule.bands[1]!.unlock_price).toBeNull();
  });

  it('states the setup fee with its GST included', async () => {
    const schedule = await service.pricing();
    expect(schedule.setup_fee).toEqual({
      base_amount: '15.00',
      gst_rate: '0.1800',
      gst_amount: '2.70',
      total_amount: '17.70',
    });
  });

  it('serves the seeded lists in a stable order', async () => {
    const { lists } = await service.lists();
    expect(lists.map((l) => l.key)).toEqual(['EDUCATION', 'PROFESSION', 'COMMUNITY']);
  });

  it('omits a retired value rather than offering it', async () => {
    const { lists } = await service.lists();
    const education = lists.find((l) => l.key === 'EDUCATION')!;
    expect(education.values.map((v) => v.id)).toEqual(['e1']);
  });

  it('flags caste and community as sensitive but education as not', async () => {
    const { lists } = await service.lists();
    const byKey = Object.fromEntries(lists.map((l) => [l.key, l.is_sensitive]));
    expect(byKey['EDUCATION']).toBe(false);
    expect(byKey['COMMUNITY']).toBe(true);
  });

  it('accepts an active id from the matching list', async () => {
    const result = await service.resolveForProfile({ education_id: 'e1' });
    expect(result.educationId).toBe('e1');
    expect(result.educationValue).toBe('B.Tech');
  });

  it('rejects a retired value', async () => {
    await expect(service.resolveForProfile({ education_id: 'e2' })).rejects.toThrow(
      /Unknown or inactive/,
    );
  });

  it('rejects an id belonging to a different list', async () => {
    // A caste/community value submitted as an education level, which a
    // per-field lookup that ignored `listKey` would happily accept.
    await expect(service.resolveForProfile({ education_id: 'c1' })).rejects.toThrow(
      /Unknown or inactive/,
    );
  });

  it('rejects an id that does not exist', async () => {
    await expect(service.resolveForProfile({ education_id: 'nope' })).rejects.toThrow(
      /Unknown or inactive/,
    );
  });

  it('names the offending field so the app can point at the dropdown', async () => {
    await expect(service.resolveForProfile({ community_id: 'e1' })).rejects.toThrow(/community_id/);
  });

  it('treats absent as untouched and null as clear, resolving neither', async () => {
    expect(await service.resolveForProfile({})).toEqual({});
    expect(await service.resolveForProfile({ education_id: null })).toEqual({});
  });

  it('resolves several fields at once', async () => {
    const result = await service.resolveForProfile({
      education_id: 'e1',
      profession_id: 'p1',
      community_id: 'c1',
    });
    expect(result).toMatchObject({
      educationId: 'e1',
      educationValue: 'B.Tech',
      professionId: 'p1',
      professionValue: 'Engineer',
      communityId: 'c1',
      communityValue: 'Aggarwal',
    });
  });

  describe('netWorthCategories', () => {
    it('serves the active bands in admin sort order', async () => {
      const bands = await service.netWorthCategories();
      expect(bands.map((b) => b.key)).toEqual(['BELOW_2CR', 'ABOVE_10CR', 'PENDING_REVIEW']);
    });

    it('omits a retired band entirely', async () => {
      const bands = await service.netWorthCategories();
      expect(bands.some((b) => b.key === 'RETIRED_BAND')).toBe(false);
    });

    it('sends rupee bounds as strings, not numbers', async () => {
      // BigInt bounds past 2^53 would silently lose precision as a number, so
      // the wire type is string and the conversion is part of the contract.
      const above = (await service.netWorthCategories()).find((b) => b.key === 'ABOVE_10CR')!;
      expect(above.min_inr).toBe('100000000');
      expect(above.max_inr).toBeNull();
      expect(typeof above.min_inr).toBe('string');
    });

    it('sends the GST-inclusive setup total, not just the base', async () => {
      // GAP-5: the client showing only the ₹15 base would quote ₹2.70 short.
      const band = (await service.netWorthCategories())[0];
      expect(band.setup_fee_amount).toBe('15.00');
      expect(band.setup_fee_total).toBe('17.70');
    });

    it('marks the review bucket as not discoverable but still returns it', async () => {
      // Returning it lets the app say "under review" instead of silently
      // omitting an option the user believes exists.
      const bands = await service.netWorthCategories();
      const pending = bands.find((b) => b.key === 'PENDING_REVIEW')!;
      expect(pending.is_discoverable).toBe(false);
    });
  });

  describe('resolveCommunityForReligion', () => {
    it('keeps a value from the religion own block', async () => {
      expect(await service.resolveCommunityForReligion({ id: 'c2' }, 'Hindu')).toEqual({
        id: 'c2',
        value: 'Brahmin - Iyer',
      });
    });

    it('keeps a value from the shared block for any religion', async () => {
      expect(await service.resolveCommunityForReligion({ id: 'c1' }, 'Sikh')).toEqual({
        id: 'c1',
        value: 'Aggarwal',
      });
    });

    it('returns null for a value from another religion', async () => {
      expect(await service.resolveCommunityForReligion({ id: 'c3' }, 'Hindu')).toBeNull();
      expect(await service.resolveCommunityForReligion({ label: 'Ansari' }, 'Hindu')).toBeNull();
    });

    it('resolves by label when the id is missing', async () => {
      expect(
        await service.resolveCommunityForReligion({ label: 'brahmin - iyer' }, 'Hindu'),
      ).toEqual({ id: 'c2', value: 'Brahmin - Iyer' });
    });

    it('skips a retired value and a blank religion', async () => {
      expect(await service.resolveCommunityForReligion({ id: 'c4' }, 'Hindu')).toBeNull();
      expect(await service.resolveCommunityForReligion({ id: 'c1' }, '')).toBeNull();
    });
  });
});
