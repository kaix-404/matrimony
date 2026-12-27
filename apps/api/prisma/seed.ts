/**
 * Idempotent seed for the reference data the application requires to function.
 *
 *   npx prisma db seed
 *
 * Every write is an upsert keyed on a stable natural key, so the script is safe
 * to re-run. This is *not* a data-migration tool: schema changes go through
 * `prisma migrate`, and reference-data changes go through the admin dashboard
 * (section 20 makes report reasons admin-configurable).
 *
 * Requires a reachable database. Start one with:
 *   docker compose -f infra/docker/docker-compose.yml up -d postgres
 */

import { randomUUID } from 'node:crypto';
import { PrismaPg } from '@prisma/adapter-pg';
import { AdminRoleSlug, PrismaClient } from '../src/prisma/prisma-client';
import { hashPassword } from '../src/common/crypto/password';
import { removeDemoProfiles, seedDemoProfiles } from './demo-profiles';
import {
  CASTE_VALUES,
  DISTRICT_VALUES,
  EDUCATION_VALUES,
  MOTHER_TONGUE_VALUES,
  PROFESSION_VALUES,
  RELIGION_VALUES,
  STATE_VALUES,
  type MasterListValueSeed,
} from './master-data-values';
import {
  ACCOUNT_SETUP_FEE,
  CRORE_INR,
  DEFAULT_INTERESTS,
  DEFAULT_PRICING,
  GST_PERCENT,
  NET_WORTH_BANDS,
  NET_WORTH_PENDING_REVIEW_KEY,
  classifyNetWorth,
  permissionCatalogueRows,
  quotePayment,
  toGstRate,
  type PricedBandKey,
} from '@matrimony/shared';

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error('DATABASE_URL is not set; the seed cannot run.');
}

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });

/** Section 4 as confirmed by the client on 2026-09-29. */
const EXPECTED_TOTALS: Record<PricedBandKey, string> = {
  BELOW_2CR: '116.82',
  TWO_CR_TO_FIVE_CR: '293.82',
  FIVE_CR_TO_TEN_CR: '588.82',
  ABOVE_10CR: '1178.82',
};

// ---------------------------------------------------------------------------
// Section 3 / 7 — net-worth bands
// ---------------------------------------------------------------------------

async function seedNetWorthCategories(): Promise<void> {
  for (const band of NET_WORTH_BANDS) {
    const pricing = DEFAULT_PRICING[band.key];

    // The band table, the pricing table and the money helper must agree, or a
    // user could be quoted a total that contradicts the published schedule.
    const quote = quotePayment(pricing.baseAmount, pricing.gstPercent);
    if (quote.totalAmount !== EXPECTED_TOTALS[band.key]) {
      throw new Error(
        `Band ${band.key} totals ${quote.totalAmount}, expected ${EXPECTED_TOTALS[band.key]}. ` +
          'Check DEFAULT_PRICING against the client schedule of 2026-09-29 before seeding.',
      );
    }

    // Copy shown to the user when picking categories. It deliberately does not say
    // "you will discover profiles in this category": a profile is discoverable
    // only when both sides agree, so the band is neither a partition nor a
    // promise.
    //
    // It no longer quotes the unlock price (client feedback, 2026-11-09): asking
    // "what is your family net worth" and answering every option with what it
    // costs to contact them made the choice look like shopping. The schedule is
    // shown on its own pricing screen, and `quotePayment` above still fails the
    // seed if the tables disagree with the client's price list.
    const description =
      'Choose the band your family\u2019s total net worth falls in. It decides who ' +
      'you can find and who can find you, and it cannot be changed later.';

    await prisma.netWorthCategoryRef.upsert({
      where: { key: band.key },
      update: {
        label: band.label,
        description,
        minInr: band.minInr,
        maxInr: band.maxInr,
        thresholdInr: band.maxInr,
        setupFeeAmount: ACCOUNT_SETUP_FEE,
        isDiscoverable: true,
        sortOrder: band.minInr === null ? 1 : Number(band.minInr / CRORE_INR) + 1,
      },
      create: {
        key: band.key,
        label: band.label,
        description,
        minInr: band.minInr,
        maxInr: band.maxInr,
        thresholdInr: band.maxInr,
        setupFeeAmount: ACCOUNT_SETUP_FEE,
        isDiscoverable: true,
        sortOrder: band.minInr === null ? 1 : Number(band.minInr / CRORE_INR) + 1,
      },
    });
  }

  // The review bucket is a row, not an enum member, and must never be
  // discoverable — a user whose category is unreviewed must see nobody.
  await prisma.netWorthCategoryRef.upsert({
    where: { key: NET_WORTH_PENDING_REVIEW_KEY },
    update: { isDiscoverable: false },
    create: {
      key: NET_WORTH_PENDING_REVIEW_KEY,
      label: 'Under manual review',
      description:
        'A net worth falling exactly on a band boundary requires manual classification. ' +
        'Discovery stays unavailable until an administrator assigns a category.',
      minInr: null,
      maxInr: null,
      thresholdInr: null,
      setupFeeAmount: ACCOUNT_SETUP_FEE,
      isDiscoverable: false,
      sortOrder: 99,
    },
  });

  // Assert the bands partition the number line. An overlap or a gap here is a
  // privacy bug: a user in the gap would classify nowhere, and a user in an
  // overlap could be classified two ways.
  const rows = await prisma.netWorthCategoryRef.findMany({
    where: { isDiscoverable: true },
    orderBy: { minInr: 'asc' },
  });
  if (rows.length !== NET_WORTH_BANDS.length) {
    throw new Error(`Expected ${NET_WORTH_BANDS.length} discoverable bands, found ${rows.length}.`);
  }
  for (const row of rows) {
    if (classifyNetWorth(row.minInr ?? 0n) !== row.key) {
      throw new Error(`Band ${row.key} does not own its own lower bound ${row.minInr}.`);
    }
  }
}

// ---------------------------------------------------------------------------
// Section 4 / 29 — pricing
// ---------------------------------------------------------------------------

async function seedPricing(): Promise<void> {
  for (const band of NET_WORTH_BANDS) {
    const defaults = DEFAULT_PRICING[band.key];
    const current = await prisma.pricingConfig.findFirst({
      where: { category: band.key, effectiveTo: null },
      orderBy: { version: 'desc' },
    });
    // Pricing is append-only, so an existing active row is left untouched.
    if (current) continue;

    const highest = await prisma.pricingConfig.aggregate({
      where: { category: band.key },
      _max: { version: true },
    });

    await prisma.pricingConfig.create({
      data: {
        category: band.key,
        baseAmount: defaults.baseAmount,
        // Stored as a fraction (0.1800 = 18%) to match the Decimal(5,4) column.
        gstRate: toGstRate(defaults.gstPercent).toFixed(4),
        version: (highest._max.version ?? 0) + 1,
        effectiveFrom: new Date('2026-01-01T00:00:00.000Z'),
        note: 'Client schedule confirmed 2026-09-29.',
      },
    });
  }

  // PENDING_REVIEW is intentionally absent: it must never be unlockable.
  const reviewPrice = await prisma.pricingConfig.count({
    where: { category: NET_WORTH_PENDING_REVIEW_KEY },
  });
  if (reviewPrice > 0) {
    throw new Error('PENDING_REVIEW must never have a price, otherwise it becomes purchasable.');
  }
}

// ---------------------------------------------------------------------------
// D3 — master lists
// ---------------------------------------------------------------------------

const MASTER_LISTS = [
  { key: 'RELIGION', label: 'Religion', isSensitive: false, sortOrder: 1 },
  { key: 'MOTHER_TONGUE', label: 'Mother tongue', isSensitive: false, sortOrder: 2 },
  { key: 'EDUCATION', label: 'Education', isSensitive: false, sortOrder: 3 },
  { key: 'PROFESSION', label: 'Profession', isSensitive: false, sortOrder: 4 },
  // The client's "sub cast" list. Caste is more sensitive than education, so it
  // keeps the flag the container already had (section 13 / D3).
  { key: 'CASTE', label: 'Sub-caste', isSensitive: true, sortOrder: 5 },
  { key: 'COMMUNITY', label: 'Community', isSensitive: true, sortOrder: 6 },
  { key: 'STATE', label: 'State', isSensitive: false, sortOrder: 7 },
  { key: 'DISTRICT', label: 'District', isSensitive: false, sortOrder: 8 },
] as const;

/**
 * Values per list, from the files the client supplied in
 * `docs/Data Points list/`. Kept in the repository rather than typed in by an
 * admin so a fresh environment comes up with usable pickers instead of seven
 * empty dropdowns.
 *
 * Client decision 26 December 2026 (item B3 in the launch checklist): the
 * Community field uses the sub-caste list, so `COMMUNITY` is seeded with the
 * same religion-scoped values as `CASTE`.
 */
const MASTER_LIST_VALUES: Record<string, MasterListValueSeed[]> = {
  RELIGION: RELIGION_VALUES,
  MOTHER_TONGUE: MOTHER_TONGUE_VALUES,
  EDUCATION: EDUCATION_VALUES,
  PROFESSION: PROFESSION_VALUES,
  CASTE: CASTE_VALUES,
  COMMUNITY: CASTE_VALUES,
  STATE: STATE_VALUES,
  DISTRICT: DISTRICT_VALUES,
};

/**
 * Profiles saved before the Community field used the sub-caste list hold only
 * `subCaste`. Match each one to its row in the COMMUNITY list so the unlocked
 * profile shows the community without asking the member to pick it again.
 * A no-op on later boots: rows already filled are skipped.
 */
async function backfillCommunitiesFromSubCaste(): Promise<void> {
  await prisma.$executeRaw`
    UPDATE "Profile" AS p
    SET "communityId" = (
      SELECT v.id
      FROM "MasterListValue" AS v
      WHERE v."listKey" = 'COMMUNITY'
        AND v."isActive" = true
        AND v.value = p."subCaste"
        AND (v."groupLabel" = p.religion OR v."groupLabel" = 'Other Sub Cast')
      ORDER BY (v."groupLabel" = p.religion) DESC, v."sortOrder" ASC
      LIMIT 1
    )
    WHERE p."communityId" IS NULL
      AND p."subCaste" IS NOT NULL
      AND EXISTS (
        SELECT 1
        FROM "MasterListValue" AS v
        WHERE v."listKey" = 'COMMUNITY'
          AND v."isActive" = true
          AND v.value = p."subCaste"
          AND (v."groupLabel" = p.religion OR v."groupLabel" = 'Other Sub Cast')
      )
  `;
}

async function seedMasterLists(): Promise<void> {
  for (const list of MASTER_LISTS) {
    await prisma.masterList.upsert({
      where: { key: list.key },
      update: { label: list.label, isSensitive: list.isSensitive, sortOrder: list.sortOrder },
      create: {
        key: list.key,
        label: list.label,
        isSensitive: list.isSensitive,
        sortOrder: list.sortOrder,
      },
    });
  }

  for (const [listKey, values] of Object.entries(MASTER_LIST_VALUES)) {
    await prisma.masterListValue.createMany({
      data: values.map((entry, index) => ({
        listKey,
        value: entry.value,
        groupLabel: entry.group ?? '',
        sortOrder: index + 1,
      })),
      skipDuplicates: true,
    });
  }
}

// ---------------------------------------------------------------------------
// Section 20 — report reasons
// ---------------------------------------------------------------------------

const REPORT_REASONS = [
  { code: 'FAKE_PROFILE', label: 'Fake profile', requiresDescription: false, sortOrder: 1 },
  {
    code: 'INCORRECT_INFORMATION',
    label: 'Incorrect information',
    requiresDescription: false,
    sortOrder: 2,
  },
  {
    code: 'INAPPROPRIATE_CONTENT',
    label: 'Inappropriate photo or content',
    requiresDescription: false,
    sortOrder: 3,
  },
  {
    code: 'INCORRECT_CONTACT',
    label: 'Incorrect contact information',
    requiresDescription: true,
    sortOrder: 4,
  },
  { code: 'HARASSMENT', label: 'Harassment', requiresDescription: true, sortOrder: 5 },
  { code: 'OTHER', label: 'Other', requiresDescription: true, sortOrder: 6 },
] as const;

async function seedReportReasons(): Promise<void> {
  for (const reason of REPORT_REASONS) {
    await prisma.reportReason.upsert({
      where: { code: reason.code },
      update: {
        label: reason.label,
        requiresDescription: reason.requiresDescription,
        sortOrder: reason.sortOrder,
      },
      create: { ...reason },
    });
  }
}

// ---------------------------------------------------------------------------
// Section 27 — curated interests (AI recommendations, client answer 1)
// ---------------------------------------------------------------------------

/**
 * Seeds the curated interest vocabulary from the shared catalogue.
 *
 * Upsert keyed on `key`. `isActive` is deliberately not in the update clause: an
 * admin who retired an interest must not have the next seed run silently revive
 * it. `label` and `sortOrder` are refreshed so a copy fix propagates.
 */
async function seedInterests(): Promise<void> {
  for (const interest of DEFAULT_INTERESTS) {
    await prisma.interest.upsert({
      where: { key: interest.key },
      update: { label: interest.label, sortOrder: interest.sortOrder },
      create: {
        key: interest.key,
        label: interest.label,
        sortOrder: interest.sortOrder,
      },
    });
  }
}

// ---------------------------------------------------------------------------
// Section 33 — permissions and roles, per client answer F2(a)
// ---------------------------------------------------------------------------

/**
 * The catalogue is imported, not restated. Guards in the API can only require a
 * key from `ADMIN_PERMISSIONS`, so seeding the same source means a key can never
 * be required but ungrantable, nor seeded but uncheckable.
 */
const PERMISSIONS = permissionCatalogueRows();

const ALL_PERMISSION_KEYS = PERMISSIONS.map((p) => p.key);

/**
 * F2(a), answered 2026-09-29: "Only Super Admin may change category or edit
 * pricing. Only Super Admin may issue a manual unlock, and every such action is
 * audit logged."
 *
 * That makes three permissions Super Admin only. `user:delete` is also held by
 * Super Admin alone as a working assumption — the questionnaire asked who may
 * delete a user and F2(a) does not answer it (docs/decisions GAP-6), so it is
 * restricted to the safest role pending a decision rather than left open.
 */
const SUPER_ADMIN_ONLY = [
  'user:change_category',
  'pricing:write',
  'unlock:grant',
  'user:delete',
  // F6: undoing a deletion is the same kind of decision as making one.
  'user:restore',
  // Which providers and flags this deployment is configured for is
  // infrastructure state, not day-to-day operations, so it is not handed to the
  // ADMIN role implicitly by the `ALL_PERMISSION_KEYS` filter below. A read-only
  // page still names every missing credential and every flag value, which is
  // enough to describe a deployment to somebody who should not have it.
  'system:read',
];

const ROLE_GRANTS = {
  SUPER_ADMIN: ALL_PERMISSION_KEYS,
  ADMIN: ALL_PERMISSION_KEYS.filter((k) => !SUPER_ADMIN_ONLY.includes(k) && k !== 'admin:manage'),
  MODERATION_ADMIN: [
    'user:read',
    'profile:read',
    'profile:approve',
    'profile:reject',
    'profile:suspend',
    // Correcting a member's own details is review work, and every write is
    // audited with a reason.
    'profile:update',
    'photo:review',
    'report:review',
    'unlock:read',
    'identity_verify:read',
    'identity_verify:review',
  ],
  FINANCE_ADMIN: [
    'user:read',
    'payment:read',
    'payment:refund',
    'unlock:read',
    'pricing:read',
    'data_request:handle',
  ],
} as const;

const ROLE_COPY = {
  SUPER_ADMIN: {
    name: 'Super Admin',
    description: 'Unrestricted access, including role management.',
  },
  ADMIN: {
    name: 'Admin',
    description:
      'Day-to-day operations. May not change net-worth categories, edit pricing, grant unlocks or delete users (F2(a)).',
  },
  MODERATION_ADMIN: {
    name: 'Moderation Admin',
    description: 'Profile, photo, report and identity review.',
  },
  FINANCE_ADMIN: {
    name: 'Finance Admin',
    description: 'Payments, refunds, pricing visibility and data requests.',
  },
} as const;

async function seedRolesAndPermissions(): Promise<void> {
  const permissionIdByKey = new Map<string, string>();
  for (const permission of PERMISSIONS) {
    const row = await prisma.permission.upsert({
      where: { key: permission.key },
      update: {
        isSensitive: permission.isSensitive,
        resource: permission.resource,
        action: permission.action,
      },
      create: permission,
    });
    permissionIdByKey.set(permission.key, row.id);
  }

  const roleSlugs = Object.keys(ROLE_GRANTS) as AdminRoleSlug[];

  for (const slug of roleSlugs) {
    const copy = ROLE_COPY[slug];
    const role = await prisma.adminRole.upsert({
      where: { slug },
      update: { name: copy.name, description: copy.description },
      create: { slug, name: copy.name, description: copy.description },
    });

    // Roles are a catalogue, so the grant set is replaced rather than merged:
    // a permission removed from a role in code must actually lose its grant.
    await prisma.adminRolePermission.deleteMany({ where: { roleId: role.id } });
    for (const key of ROLE_GRANTS[slug]) {
      const permissionId = permissionIdByKey.get(key);
      if (!permissionId) throw new Error(`Unknown permission key in grant matrix: ${key}`);
      await prisma.adminRolePermission.create({ data: { roleId: role.id, permissionId } });
    }
  }

  // F2(a) is the client's stated policy, so assert it rather than trust the
  // matrix above. A guard that checks a role *name* is weak, so this checks
  // that the sensitive permission is held by exactly one role, and that role
  // is Super Admin.
  for (const key of SUPER_ADMIN_ONLY) {
    const permission = await prisma.permission.findUnique({
      where: { key },
      include: { roleGrants: true },
    });
    if (!permission) throw new Error(`Missing permission ${key}`);
    if (permission.roleGrants.length !== 1) {
      throw new Error(
        `F2(a): "${key}" must be granted to exactly one role, found ${permission.roleGrants.length}.`,
      );
    }
    const holdingRole = await prisma.adminRole.findUnique({
      where: { id: permission.roleGrants[0]!.roleId },
    });
    if (holdingRole?.slug !== 'SUPER_ADMIN') {
      throw new Error(`F2(a): "${key}" is granted to ${holdingRole?.slug}, expected SUPER_ADMIN.`);
    }
  }
}

/**
 * Optionally creates the first Super Admin from the environment.
 *
 * There is no default administrator and no default password: seeding a known
 * credential into every environment is how a production database ends up with a
 * published login. When `SEED_ADMIN_EMAIL` and `SEED_ADMIN_PASSWORD` are both
 * set the account is created (or the existing one is left untouched), hashed the
 * same way login verifies it, and granted the Super Admin role.
 *
 * Re-running never rewrites an existing password, so rotating it through the
 * application is not undone by the next `prisma db seed`. Returns true when a
 * new administrator was created, false when one already existed or the step was
 * skipped.
 */
async function seedBootstrapAdmin(): Promise<{ created: boolean; skipped: boolean }> {
  const email = process.env.SEED_ADMIN_EMAIL?.trim().toLowerCase();
  const password = process.env.SEED_ADMIN_PASSWORD;

  if (!email || !password) {
    return { created: false, skipped: true };
  }

  if (password.length < 12) {
    throw new Error('SEED_ADMIN_PASSWORD must be at least 12 characters.');
  }

  const role = await prisma.adminRole.findUnique({ where: { slug: AdminRoleSlug.SUPER_ADMIN } });
  if (!role) {
    throw new Error('SUPER_ADMIN role is missing; roles and permissions must be seeded first.');
  }

  const existing = await prisma.adminUser.findUnique({ where: { email }, select: { id: true } });
  const admin = await prisma.adminUser.upsert({
    where: { email },
    // An empty update means an existing administrator keeps its current password.
    update: {},
    create: {
      id: randomUUID(),
      email,
      name: process.env.SEED_ADMIN_NAME?.trim() || 'Bootstrap Administrator',
      passwordHash: hashPassword(password),
    },
    select: { id: true },
  });

  await prisma.adminRoleAssignment.upsert({
    where: { adminId_roleId: { adminId: admin.id, roleId: role.id } },
    update: {},
    create: { adminId: admin.id, roleId: role.id },
  });

  return { created: existing === null, skipped: false };
}

/**
 * Fixture profiles are opt-in per deployment, by environment variable.
 *
 * The API image seeds on every boot (a free-plan Render service has no
 * pre-deploy command), so this runs on every deploy whether or not anyone wanted
 * it. The variable is what makes it a decision rather than a surprise: `true`
 * creates the fixtures, `remove` deletes them, and anything else leaves the
 * database alone. See docs/ops/demo-profiles.md.
 */
async function seedDemoFixtures(): Promise<string> {
  const mode = (process.env.SEED_DEMO_PROFILES ?? '').trim().toLowerCase();

  if (mode !== 'true' && mode !== '1' && mode !== 'remove') {
    return 'skipped (set SEED_DEMO_PROFILES=true to create, remove to delete)';
  }

  // Fixtures are optional, and this seed runs in the boot chain: a throw here
  // would stop the API from starting, taking authentication and discovery down
  // over demo data. Reference data above stays fail-hard, because a half-seeded
  // catalogue is worse than a server that refuses to boot.
  try {
    if (mode === 'remove') {
      return `${await removeDemoProfiles(prisma)} removed`;
    }
    const result = await seedDemoProfiles(prisma);
    return `${result.created} created, ${result.existing} already present`;
  } catch (error) {
    console.error('Demo fixture seed failed; the API will start without it:', error);
    return `failed: ${error instanceof Error ? error.message : String(error)}`;
  }
}

async function main(): Promise<void> {
  await seedNetWorthCategories();
  await seedPricing();
  await seedMasterLists();
  await backfillCommunitiesFromSubCaste();
  await seedReportReasons();
  await seedInterests();
  await seedRolesAndPermissions();
  const bootstrapAdmin = await seedBootstrapAdmin();
  const demoFixtures = await seedDemoFixtures();

  const [bands, activePrices, lists, listValues, reasons, interests, permissions, roles, admins] =
    await Promise.all([
      prisma.netWorthCategoryRef.count(),
      prisma.pricingConfig.count({ where: { effectiveTo: null } }),
      prisma.masterList.count(),
      prisma.masterListValue.count(),
      prisma.reportReason.count(),
      prisma.interest.count(),
      prisma.permission.count(),
      prisma.adminRole.count(),
      prisma.adminUser.count(),
    ]);

  console.log('Seed complete.');
  console.log(`  net-worth bands     : ${bands} (4 discoverable + 1 review bucket)`);
  console.log(`  active price configs: ${activePrices} (review bucket excluded)`);
  console.log(
    `  master lists        : ${lists} (${listValues} seeded values from docs/Data Points list)`,
  );
  console.log(`  report reasons      : ${reasons}`);
  console.log(`  interests           : ${interests}`);
  console.log(`  permissions         : ${permissions}`);
  console.log(`  roles               : ${roles}`);
  console.log(`  administrators      : ${admins}`);
  console.log(`  demo profiles       : ${demoFixtures}`);
  if (bootstrapAdmin.skipped) {
    console.log(
      '  bootstrap admin     : skipped (set SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD to create one)',
    );
  } else {
    console.log(
      `  bootstrap admin     : ${bootstrapAdmin.created ? 'created' : 'already present'}`,
    );
  }
  const setupQuote = quotePayment(ACCOUNT_SETUP_FEE, GST_PERCENT);
  console.log(
    `  setup fee           : \u20b9${setupQuote.baseAmount} + ${GST_PERCENT}% GST ` +
      `= \u20b9${setupQuote.totalAmount} payable`,
  );
}

main()
  .catch((error: unknown) => {
    console.error('Seed failed:', error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
