import {
  BadRequestException,
  ConflictException,
  ServiceUnavailableException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { NOTIFICATION_EVENTS } from '@matrimony/shared';
import { AdminService } from './admin.service';
import { FrozenClock } from '../common/clock/clock.service';
import { verifyPassword } from '../common/crypto/password';

/**
 * How a list asks for one page, in the shape Prisma takes it.
 *
 * The member list also searches contact details with `OR`, so the type carries
 * that too, and `pageOf` ignores it: the search is the member list's own, and a
 * queue is only ever filtered by a status. One alias rather than four copies,
 * so adding the next cursor-paged list cannot leave a fifth shape behind.
 */
interface PageQuery {
  take?: number;
  where?: {
    status?: string;
    OR?: Array<{ mobile?: { contains: string }; email?: { contains: string } }>;
  };
  cursor?: { id: string };
  skip?: number;
}

/**
 * The rows a page request cuts out of an already-filtered list.
 *
 * A cursor that is not in the filtered list — a stale link, or a row that has
 * since left the queue, as approving a pending profile does — gets no rows at
 * all rather than an error. The mock says the same, so the fallback that guards
 * against an empty page is the thing under test rather than silent.
 */
function slicePage<T extends { id: string }>(rows: T[], options: PageQuery): T[] {
  const from =
    options.cursor === undefined ? 0 : rows.findIndex((row) => row.id === options.cursor!.id);
  if (from === -1) return [];
  const page = rows.slice(from + (options.skip ?? 0));
  return typeof options.take === 'number' ? page.slice(0, options.take) : page;
}

/** One page of a queue: its status filter, then the page itself. */
function pageOf<T extends { id: string }>(rows: T[], options: PageQuery = {}): T[] {
  const wanted = options.where?.status;
  const filtered =
    wanted === undefined
      ? rows
      : rows.filter((row) => (row as unknown as { status?: string }).status === wanted);
  return slicePage(filtered, options);
}

/**
 * `AdminService` role-management tests — section 24.
 *
 * The interesting behaviour is not the happy path but the refusals that keep the
 * system administrable: an administrator cannot change their own roles, and the
 * last Super Admin cannot be revoked. Both are the kind of rule that, once
 * broken, is only discovered when nobody can grant a permission back.
 */

interface RoleSeed {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  permissions: Array<{
    permission: { key: string; resource: string; action: string; isSensitive: boolean };
  }>;
}

interface CreateAdminData {
  id: string;
  email: string;
  name: string;
  passwordHash: string;
  roles: {
    create: Array<{
      role: { connect: { id: string } };
      grantedByAdminId: string;
    }>;
  };
}

function setup() {
  const roles: RoleSeed[] = [
    {
      id: 'role_super',
      slug: 'SUPER_ADMIN',
      name: 'Super Admin',
      description: null,
      permissions: [
        { permission: { key: 'user:read', resource: 'user', action: 'read', isSensitive: false } },
      ],
    },
    {
      id: 'role_fin',
      slug: 'FINANCE_ADMIN',
      name: 'Finance Admin',
      description: 'payments',
      permissions: [],
    },
    {
      id: 'role_mod',
      slug: 'MODERATION_ADMIN',
      name: 'Moderation Admin',
      description: null,
      permissions: [],
    },
  ];

  const admins = [
    {
      id: 'admin_actor',
      email: 'actor@example.com',
      name: 'Actor',
      status: 'ACTIVE',
      mfaSecret: null as string | null,
      phone: null as string | null,
      lastLoginAt: null as Date | null,
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      roles: [{ role: { slug: 'SUPER_ADMIN' } }],
    },
    {
      id: 'admin_target',
      email: 'target@example.com',
      name: 'Target',
      status: 'ACTIVE',
      mfaSecret: 'v1.iv.tag.ciphertext' as string | null,
      phone: null as string | null,
      lastLoginAt: null as Date | null,
      createdAt: new Date('2026-02-01T00:00:00.000Z'),
      roles: [{ role: { slug: 'FINANCE_ADMIN' } }],
    },
  ];

  const assignments: Array<{ adminId: string; roleId: string; grantedByAdminId?: string }> = [
    { adminId: 'admin_actor', roleId: 'role_super' },
    { adminId: 'admin_target', roleId: 'role_fin' },
  ];

  const categories = [
    { key: 'BELOW_2CR', isActive: true, isDiscoverable: true },
    { key: 'ABOVE_10CR', isActive: true, isDiscoverable: true },
    { key: 'PENDING_REVIEW', isActive: true, isDiscoverable: false },
  ];

  const users = [
    {
      id: 'user_1',
      networthCategory: 'BELOW_2CR',
      status: 'ACTIVE' as string,
      email: 'asha.rao@example.com' as string | null,
      mobile: '9876543210',
      createdAt: new Date('2026-09-01T04:00:00.000Z'),
      lastLoginAt: new Date('2026-11-05T06:30:00.000Z') as Date | null,
      isPhoneVerified: true,
      identityVerifiedAt: new Date('2026-09-05T06:00:00.000Z') as Date | null,
      setupFeePaidAt: new Date('2026-09-05T06:05:00.000Z') as Date | null,
      categoryReviewNote: null as string | null,
      categoryChangedAt: null as Date | null,
      deletedAt: null as Date | null,
      isAnonymised: false,
      purgeAfter: null as Date | null,
      deletionRequestedAt: null as Date | null,
      failedLoginCount: 0,
      lockedUntil: null as Date | null,
      profile: { id: 'profile_1', status: 'APPROVED', visibility: 'ACTIVE' } as {
        id: string;
        status: string;
        visibility: string;
      } | null,
    },
    {
      id: 'user_2',
      networthCategory: 'BELOW_2CR',
      status: 'ACTIVE' as string,
      email: 'RAVI@Example.com' as string | null,
      mobile: '9123456780',
      createdAt: new Date('2026-09-02T04:00:00.000Z'),
      isAnonymised: false,
      purgeAfter: null as Date | null,
      deletionRequestedAt: null as Date | null,
      failedLoginCount: 0,
      lockedUntil: null as Date | null,
    },
    {
      id: 'user_3',
      networthCategory: 'BELOW_2CR',
      status: 'SUSPENDED' as string,
      email: null as string | null,
      mobile: '9000000001',
      createdAt: new Date('2026-09-03T04:00:00.000Z'),
      isAnonymised: false,
      purgeAfter: null as Date | null,
      deletionRequestedAt: null as Date | null,
      failedLoginCount: 0,
      lockedUntil: null as Date | null,
    },
  ];

  const photos = [
    {
      id: 'photo_1',
      profileId: 'profile_2',
      status: 'PENDING_REVIEW' as string,
      photoType: 'SINGLE',
      objectKey: 'photos/profile_2/1.jpg',
      createdAt: new Date('2026-10-01T00:00:00.000Z'),
      reviewedAt: null as Date | null,
      rejectionReason: null as string | null,
      reviewedByAdminId: null as string | null,
      profile: { firstName: 'Ravi', userId: 'user_2' },
    },
  ];

  // Section 26 review queue. `profileRow` is the one the review tests act on;
  // it starts DRAFT-then-submitted, because a member has to submit before an
  // admin can have anything to review.
  const profiles = [
    {
      id: 'profile_row_1',
      userId: 'user_2',
      firstName: 'Meera',
      lastName: 'Iyer',
      city: 'Chennai',
      dateOfBirth: new Date('1992-03-04T00:00:00.000Z'),
      status: 'PENDING_REVIEW' as string,
      updatedAt: new Date('2026-10-10T09:00:00.000Z'),
      approvedAt: null as Date | null,
      approvedByAdminId: null as string | null,
      rejectedAt: null as Date | null,
      rejectionReason: null as string | null,
      deletedAt: null as Date | null,
      photos: [{ objectKey: 'photos/user_2/1.jpg' }],
    },
  ];

  const reports = [
    {
      id: 'rep_1',
      status: 'OPEN' as string,
      description: 'Suspected fake profile',
      reviewNotes: null as string | null,
      actionTaken: null as string | null,
      resolvedAt: null as Date | null,
      resolvedByAdminId: null as string | null,
      createdAt: new Date('2026-10-10T00:00:00.000Z'),
      updatedAt: new Date('2026-10-10T00:00:00.000Z'),
      reporterId: 'user_1',
      reportedProfileId: 'profile_2',
      reportedUserId: 'user_2' as string | null,
      reason: { code: 'FAKE_PROFILE' },
    },
  ];

  const pricing: Array<{
    id: string;
    category: string;
    baseAmount: string;
    gstRate: string;
    version: number;
    effectiveFrom: Date;
    effectiveTo: Date | null;
    note: string | null;
    createdByAdminId: string | null;
    createdAt: Date;
  }> = [
    {
      id: 'price_old',
      category: 'BELOW_2CR',
      baseAmount: '50.00',
      gstRate: '0.1800',
      version: 1,
      effectiveFrom: new Date('2026-01-01T00:00:00.000Z'),
      effectiveTo: null,
      note: null,
      createdByAdminId: null,
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
    },
  ];

  const dataRequests = [
    {
      id: 'dr_1',
      userId: 'user_1',
      type: 'EXPORT',
      status: 'REQUESTED',
      requestedAt: new Date('2026-10-01T00:00:00.000Z'),
      dueAt: new Date('2026-10-31T00:00:00.000Z'),
      completedAt: null as Date | null,
      resolutionNotes: null as string | null,
      handledByAdminId: null as string | null,
    },
  ];

  /**
   * Two stored identity checks: one passed, one refused at the DigiLocker consent
   * screen. They differ in every field the support view renders, which is what
   * lets the mapping test tell a real copy from a coincidence.
   */
  const verifications = [
    {
      id: 'ver_1',
      userId: 'user_1',
      provider: 'DIGILOCKER',
      vendor: 'CASHFREE' as string | null,
      status: 'VERIFIED' as string,
      aadhaarLast4: '4321' as string | null,
      yearOfBirth: 1990 as number | null,
      failureCode: null as string | null,
      failureReason: null as string | null,
      verifiedAt: new Date('2026-10-05T06:00:00.000Z') as Date | null,
      documentObjectKey: null as string | null,
      documentMimeType: null as string | null,
      documentSubmittedAt: null as Date | null,
      reviewedAt: null as Date | null,
      reviewedByAdminId: null as string | null,
      reviewNote: null as string | null,
      createdAt: new Date('2026-10-05T05:55:00.000Z'),
      updatedAt: new Date('2026-10-05T06:00:00.000Z'),
      user: { mobile: '9876543210', status: 'ACTIVE' },
      consentRecord: { grantedAt: new Date('2026-10-05T05:54:59.000Z') } as {
        grantedAt: Date;
      } | null,
    },
    {
      id: 'ver_2',
      userId: 'user_2',
      provider: 'DIGILOCKER',
      vendor: null as string | null,
      status: 'FAILED' as string,
      aadhaarLast4: null as string | null,
      yearOfBirth: null as number | null,
      failureCode: 'DIGILOCKER_CONSENT_DENIED' as string | null,
      failureReason: 'The member declined to share the Aadhaar document.' as string | null,
      verifiedAt: null as Date | null,
      documentObjectKey: null as string | null,
      documentMimeType: null as string | null,
      documentSubmittedAt: null as Date | null,
      reviewedAt: null as Date | null,
      reviewedByAdminId: null as string | null,
      reviewNote: null as string | null,
      createdAt: new Date('2026-10-06T09:30:00.000Z'),
      updatedAt: new Date('2026-10-06T09:31:00.000Z'),
      user: { mobile: '9123456780', status: 'PENDING_VERIFICATION' },
      consentRecord: null as { grantedAt: Date } | null,
    },
    {
      // The manual fallback, waiting for a person. It is the only row with a
      // document, which is what makes the signed-link behaviour observable.
      id: 'ver_3',
      userId: 'user_3',
      provider: 'MANUAL_DOCUMENT',
      vendor: null as string | null,
      status: 'PENDING' as string,
      aadhaarLast4: null as string | null,
      yearOfBirth: null as number | null,
      failureCode: null as string | null,
      failureReason: null as string | null,
      verifiedAt: null as Date | null,
      documentObjectKey: 'verification/user_3/doc.jpg' as string | null,
      documentMimeType: 'image/jpeg' as string | null,
      documentSubmittedAt: new Date('2026-10-07T08:00:00.000Z') as Date | null,
      reviewedAt: null as Date | null,
      reviewedByAdminId: null as string | null,
      reviewNote: null as string | null,
      createdAt: new Date('2026-10-07T08:00:00.000Z'),
      updatedAt: new Date('2026-10-07T08:00:00.000Z'),
      user: { mobile: '9000000001', status: 'PENDING_VERIFICATION' },
      consentRecord: { grantedAt: new Date('2026-10-07T07:59:00.000Z') } as {
        grantedAt: Date;
      } | null,
    },
  ];

  const prisma = {
    user: {
      findMany: async (options: PageQuery = {}) => {
        let rows = users;
        if (options.where?.status) {
          rows = rows.filter((row) => row.status === options.where!.status);
        }
        if (options.where?.OR) {
          rows = rows.filter((row) =>
            (options.where!.OR ?? []).some((clause) => {
              if (clause.mobile) {
                return row.mobile.includes(clause.mobile.contains);
              }
              if (clause.email) {
                return (row.email ?? '')
                  .toLowerCase()
                  .includes(clause.email.contains.toLowerCase());
              }
              return false;
            }),
          );
        }
        return slicePage(rows, options);
      },
      findUnique: async ({ where }: { where: { id: string } }) =>
        users.find((u) => u.id === where.id) ?? null,
      update: jest.fn(
        async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
          const user = users.find((u) => u.id === where.id)!;
          Object.assign(user, data);
          return user;
        },
      ),
      updateMany: jest.fn(
        async ({
          where,
          data,
        }: {
          where: { id: string; status?: { not: string } };
          data: Record<string, unknown>;
        }) => {
          const user = users.find((u) => u.id === where.id);
          if (!user) return { count: 0 };
          if (where.status?.not && user.status === where.status.not) return { count: 0 };
          Object.assign(user, data);
          return { count: 1 };
        },
      ),
    },
    netWorthCategoryRef: {
      findUnique: async ({ where }: { where: { key: string } }) =>
        categories.find((c) => c.key === where.key) ?? null,
    },
    pricingConfig: {
      findFirst: async ({ where }: { where: { category: string; effectiveTo: null } }) =>
        pricing.find((p) => p.category === where.category && p.effectiveTo === null) ?? null,
      update: jest.fn(
        async ({ where, data }: { where: { id: string }; data: { effectiveTo: Date } }) => {
          const row = pricing.find((p) => p.id === where.id)!;
          row.effectiveTo = data.effectiveTo;
          return row;
        },
      ),
      aggregate: async ({ where }: { where: { category: string } }) => ({
        _max: {
          version: pricing
            .filter((p) => p.category === where.category)
            .reduce((max, p) => Math.max(max, p.version), 0),
        },
      }),
      create: jest.fn(
        async ({ data }: { data: Omit<(typeof pricing)[number], 'id' | 'createdAt'> }) => {
          const row = {
            id: `price_${pricing.length + 1}`,
            ...data,
            createdAt: new Date('2026-10-14T12:00:00.000Z'),
          };
          pricing.push(row);
          return row;
        },
      ),
      findMany: async () =>
        [...pricing].sort(
          (a, b) =>
            a.category.localeCompare(b.category) ||
            b.effectiveFrom.getTime() - a.effectiveFrom.getTime(),
        ),
    },
    profile: {
      findUnique: async ({ where }: { where: { id?: string; userId?: string } }) => {
        if (where.id === 'profile_1') return { id: 'profile_1', userId: 'user_1' };
        if (where.userId !== undefined) {
          return profiles.find((p) => p.userId === where.userId) ?? null;
        }
        return profiles.find((p) => p.id === where.id) ?? null;
      },
      findMany: async (options: PageQuery = {}) => pageOf(profiles, options),
      update: jest.fn(
        async ({
          where,
          data,
        }: {
          where: { id?: string; userId?: string };
          data: Record<string, unknown>;
        }) => {
          const row = profiles.find((p) =>
            where.id !== undefined ? p.id === where.id : p.userId === where.userId,
          )!;
          Object.assign(row, data);
          return row;
        },
      ),
      updateMany: jest.fn(
        async ({ where, data }: { where: { userId: string }; data: Record<string, unknown> }) => {
          const rows = profiles.filter((p) => p.userId === where.userId);
          for (const row of rows) Object.assign(row, data);
          return { count: rows.length };
        },
      ),
    },
    adminGrantAudit: {
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({
        id: 'grant_1',
        ...data,
        createdAt: new Date('2026-10-14T12:00:00.000Z'),
      })),
    },
    dataRequest: {
      findMany: async (options: PageQuery = {}) => pageOf(dataRequests, options),
      findUnique: async ({ where }: { where: { id: string } }) =>
        dataRequests.find((r) => r.id === where.id) ?? null,
      update: jest.fn(
        async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
          const row = dataRequests.find((r) => r.id === where.id)!;
          Object.assign(row, data);
          return row;
        },
      ),
    },
    identityVerification: {
      findMany: jest.fn(async (options: PageQuery = {}) => pageOf(verifications, options)),
      findUnique: async ({ where }: { where: { id: string } }) =>
        verifications.find((row) => row.id === where.id) ?? null,
      update: jest.fn(
        async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
          const row = verifications.find((r) => r.id === where.id)!;
          Object.assign(row, data);
          return row;
        },
      ),
    },
    report: {
      findMany: async (options: PageQuery = {}) => pageOf(reports, options),
      findUnique: async ({ where }: { where: { id: string } }) =>
        reports.find((r) => r.id === where.id) ?? null,
      update: jest.fn(
        async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
          const row = reports.find((r) => r.id === where.id)!;
          Object.assign(row, data);
          return row;
        },
      ),
    },
    profilePhoto: {
      findMany: async (options: PageQuery = {}) => pageOf(photos, options),
      findUnique: async ({ where }: { where: { id: string } }) =>
        photos.find((p) => p.id === where.id) ?? null,
      update: jest.fn(
        async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
          const row = photos.find((p) => p.id === where.id)!;
          Object.assign(row, data);
          return row;
        },
      ),
    },
    $transaction: async <T>(fn: (tx: typeof prisma) => Promise<T>): Promise<T> => fn(prisma),
    adminRole: {
      findMany: async ({ where }: { where?: { slug?: { in: string[] } } } = {}) => {
        const list = where?.slug?.in ? roles.filter((r) => where.slug!.in.includes(r.slug)) : roles;
        return list.map((r) => ({ ...r }));
      },
      findUnique: async ({ where }: { where: { slug?: string; id?: string } }) =>
        roles.find((r) => r.slug === where.slug || r.id === where.id) ?? null,
    },
    adminRolePermission: {
      findMany: async ({ where }: { where: { role: { slug: { in: string[] } } } }) =>
        roles
          .filter((role) => where.role.slug.in.includes(role.slug))
          .flatMap((role) => role.permissions.map((grant) => ({ permission: grant.permission }))),
    },
    adminUser: {
      findMany: async (options: PageQuery = {}) => pageOf(admins, options),
      findUnique: async ({ where }: { where: { id: string } }) =>
        admins.find((a) => a.id === where.id) ?? null,
      update: jest.fn(
        async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
          const admin = admins.find((a) => a.id === where.id)!;
          Object.assign(admin, data);
          return admin;
        },
      ),
      create: jest.fn(async ({ data }: { data: CreateAdminData }) => {
        const slugFor = (id: string) => roles.find((r) => r.id === id)!.slug;
        const roleSlugs: string[] = [];
        for (const entry of data.roles.create) {
          const slug = slugFor(entry.role.connect.id);
          roleSlugs.push(slug);
          assignments.push({
            adminId: data.id,
            roleId: entry.role.connect.id,
            grantedByAdminId: entry.grantedByAdminId,
          });
        }
        return {
          id: data.id,
          email: data.email,
          name: data.name,
          status: 'ACTIVE',
          lastLoginAt: null,
          createdAt: new Date('2026-10-14T00:00:00.000Z'),
          roles: roleSlugs.map((slug) => ({ role: { slug } })),
        };
      }),
    },
    adminRoleAssignment: {
      findUnique: async ({
        where,
      }: {
        where: { adminId_roleId: { adminId: string; roleId: string } };
      }) =>
        assignments.find(
          (a) =>
            a.adminId === where.adminId_roleId.adminId && a.roleId === where.adminId_roleId.roleId,
        ) ?? null,
      create: jest.fn(async ({ data }: { data: { adminId: string; roleId: string } }) => {
        assignments.push(data);
        return data;
      }),
      deleteMany: async ({ where }: { where: { adminId: string; roleId: string } }) => {
        let count = 0;
        for (let i = assignments.length - 1; i >= 0; i -= 1) {
          if (
            assignments[i]!.adminId === where.adminId &&
            assignments[i]!.roleId === where.roleId
          ) {
            assignments.splice(i, 1);
            count += 1;
          }
        }
        return { count };
      },
      count: async ({ where }: { where: { roleId: string } }) =>
        assignments.filter((a) => a.roleId === where.roleId).length,
    },
  };

  const communityValues = [
    {
      id: 'cv_hindu',
      listKey: 'COMMUNITY',
      isActive: true,
      value: 'Brahmin - Iyer',
      groupLabel: 'Hindu',
    },
    {
      id: 'cv_shared',
      listKey: 'COMMUNITY',
      isActive: true,
      value: 'Vokkaliga',
      groupLabel: 'Other Sub Cast',
    },
    {
      id: 'cv_muslim',
      listKey: 'COMMUNITY',
      isActive: true,
      value: 'Ansari',
      groupLabel: 'Muslim',
    },
  ];
  /**
   * Mirrors the COMMUNITY lookup in `MasterDataService`: a value fits only its
   * own religion block or the shared block, so a foreign value returns null.
   */
  const masterData = {
    resolveCommunityForReligion: jest.fn(
      async (choice: { id?: string | null; label?: string | null }, religion: string | null) => {
        const group = religion?.trim() ?? '';
        const id = choice.id?.trim() ?? '';
        const label = choice.label?.trim() ?? '';
        if (group === '' || (id === '' && label === '')) return null;
        const rows = communityValues.filter(
          (row) =>
            row.listKey === 'COMMUNITY' &&
            row.isActive &&
            (row.groupLabel === group || row.groupLabel === 'Other Sub Cast'),
        );
        const byId = id === '' ? undefined : rows.find((row) => row.id === id);
        const byLabel =
          label === '' ? [] : rows.filter((row) => row.value.toLowerCase() === label.toLowerCase());
        const hit = byId ?? byLabel.find((row) => row.groupLabel === group) ?? byLabel[0];
        return hit ? { id: hit.id, value: hit.value } : null;
      },
    ),
  };

  const audit = { record: jest.fn(async () => undefined) };
  const clock = new FrozenClock(new Date('2026-10-14T12:00:00.000Z'));
  // Recorded rather than queried: what these tests care about is which member
  // learns of a decision, not how the notification row is stored.
  const notifications = { created: [] as Array<Record<string, unknown>> };
  // Stands in for the bucket: the view's job is to carry a signed URL, and the
  // signing itself is covered by the storage tests.
  const storage = { presignDownload: async (key: string) => `https://cdn.test/${key}?sig=abc` };
  const sms = { configured: true, sendOtp: jest.fn(async () => ({ providerMessageId: 'x' })) };
  /**
   * The identity state machine, recorded rather than re-implemented: its own
   * suite covers what an approval does, so what is checked here is that the
   * console asks for the decision and audits what came back.
   */
  const verificationDecisions: Array<Record<string, unknown>> = [];
  const identityService = {
    decideManualVerification: async (input: Record<string, unknown>) => {
      verificationDecisions.push(input);
      const row = verifications.find((entry) => entry.id === input['verificationId'])!;
      Object.assign(row, {
        status: input['decision'] === 'APPROVE' ? 'VERIFIED' : 'FAILED',
        reviewedAt: clock.now(),
      });
    },
  };
  const build = (overrides: { smsConfigured?: boolean; nodeEnv?: string } = {}) =>
    new AdminService(
      prisma as never,
      audit as never,
      clock,
      {
        create: async (input: Record<string, unknown>) => {
          notifications.created.push(input);
          return { id: `notif_${notifications.created.length}` };
        },
      } as never,
      storage as never,
      identityService as never,
      { ...sms, configured: overrides.smsConfigured ?? true } as never,
      masterData as never,
      { NODE_ENV: overrides.nodeEnv ?? 'test' } as never,
    );
  const service = build();

  return {
    build,
    photos,
    profiles,
    service,
    prisma,
    audit,
    notifications,
    storage,
    admins,
    assignments,
    users,
    pricing,
    dataRequests,
    reports,
    verifications,
    verificationDecisions,
    communityValues,
  };
}

describe('AdminService.getSession', () => {
  it('returns the administrator with the permissions their roles actually grant', async () => {
    const { service } = setup();

    const session = await service.getSession({ id: 'admin_actor', roles: ['SUPER_ADMIN'] });

    // The console draws its sidebar from this set, so it has to be the resolved
    // grants rather than the roles: a link the API would refuse must not appear.
    expect(session).toEqual({
      id: 'admin_actor',
      email: 'actor@example.com',
      name: 'Actor',
      roles: ['SUPER_ADMIN'],
      permissions: ['user:read'],
    });
  });

  it('resolves nothing for a role that grants nothing', async () => {
    const { service } = setup();

    const session = await service.getSession({ id: 'admin_target', roles: ['FINANCE_ADMIN'] });

    expect(session.permissions).toEqual([]);
  });

  it('refuses a token whose administrator no longer exists', async () => {
    const { service } = setup();

    // A deleted administrator's access token stays valid for up to 15
    // minutes; answering 401 is what makes the console sign them out.
    await expect(
      service.getSession({ id: 'admin_gone', roles: ['SUPER_ADMIN'] }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });
});

describe('AdminService.listRoles', () => {
  it('projects each role with the permission keys it grants', async () => {
    const { service } = setup();
    const roles = await service.listRoles();

    expect(roles.map((r) => r.slug)).toEqual(['SUPER_ADMIN', 'FINANCE_ADMIN', 'MODERATION_ADMIN']);
    const superAdmin = roles.find((r) => r.slug === 'SUPER_ADMIN')!;
    expect(superAdmin.permissions).toEqual([
      { key: 'user:read', resource: 'user', action: 'read', sensitive: false },
    ]);
  });
});

describe('AdminService.reviewVerification', () => {
  it('delegates the decision and audits the change it produced', async () => {
    const { service, audit, verificationDecisions, verifications } = setup();

    const view = await service.reviewVerification('ver_3', { decision: 'APPROVE' }, 'admin_actor');

    expect(verificationDecisions).toEqual([
      {
        verificationId: 'ver_3',
        decision: 'APPROVE',
        note: undefined,
        adminId: 'admin_actor',
      },
    ]);
    expect(view.status).toBe('VERIFIED');
    expect(view.documentUrl).toBe('https://cdn.test/verification/user_3/doc.jpg?sig=abc');
    expect(verifications.find((row) => row.id === 'ver_3')!.status).toBe('VERIFIED');
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        actorAdminId: 'admin_actor',
        action: 'identity_verification:review',
        resourceId: 'ver_3',
        previousValue: { status: 'PENDING' },
        newValue: { status: 'VERIFIED', decision: 'APPROVE' },
      }),
    );
  });

  it('passes a rejection reason through to the member', async () => {
    const { service, verificationDecisions } = setup();

    await service.reviewVerification(
      'ver_3',
      { decision: 'REJECT', note: 'The photograph is too blurred to read.' },
      'admin_actor',
    );

    expect(verificationDecisions[0]).toEqual({
      verificationId: 'ver_3',
      decision: 'REJECT',
      note: 'The photograph is too blurred to read.',
      adminId: 'admin_actor',
    });
  });

  it('404s for a check that does not exist, without deciding anything', async () => {
    const { service, verificationDecisions } = setup();

    await expect(
      service.reviewVerification('missing', { decision: 'APPROVE' }, 'admin_actor'),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(verificationDecisions).toHaveLength(0);
  });
});

describe('AdminService.listVerifications', () => {
  it('starts at the first page when the cursor has left the queue', async () => {
    const { service } = setup();

    // The check was decided a moment ago, so the row a stale link names is no
    // longer in this filter; Prisma answers that with nothing at all, and the
    // console must not read it as "no check has this status".
    const queue = await service.listVerifications(20, 'ver_gone', 'VERIFIED');

    expect(queue.verifications.map((check) => check.id)).toEqual(['ver_1']);
    expect(queue.cursorReset).toBe(true);
  });

  it('maps a passed check to the support view, timestamps included', async () => {
    const { service } = setup();
    const { verifications } = await service.listVerifications();

    expect(verifications[0]).toEqual({
      id: 'ver_1',
      userId: 'user_1',
      memberMobile: '9876543210',
      memberStatus: 'ACTIVE',
      provider: 'DIGILOCKER',
      vendor: 'CASHFREE',
      status: 'VERIFIED',
      aadhaarLast4: '4321',
      yearOfBirth: 1990,
      failureCode: null,
      failureReason: null,
      consentedAt: '2026-10-05T05:54:59.000Z',
      verifiedAt: '2026-10-05T06:00:00.000Z',
      documentUrl: null,
      documentSubmittedAt: null,
      reviewedAt: null,
      reviewNote: null,
      createdAt: '2026-10-05T05:55:00.000Z',
      updatedAt: '2026-10-05T06:00:00.000Z',
    });
  });

  it('carries the reason and code for a check that did not pass', async () => {
    const { service } = setup();
    const { verifications } = await service.listVerifications();
    const failed = verifications.find((row) => row.id === 'ver_2')!;

    expect(failed.status).toBe('FAILED');
    expect(failed.failureCode).toBe('DIGILOCKER_CONSENT_DENIED');
    expect(failed.failureReason).toBe('The member declined to share the Aadhaar document.');
    // No consent row and no vendor recorded: both are nullable columns, and the
    // view has to render an em dash rather than "undefined" for them.
    expect(failed.consentedAt).toBeNull();
    expect(failed.vendor).toBeNull();
    expect(failed.verifiedAt).toBeNull();
  });

  it('narrows to one stored status and omits the predicate when none is asked for', async () => {
    const { service, prisma } = setup();

    const filtered = await service.listVerifications(20, undefined, 'FAILED');
    expect(filtered.verifications.map((row) => row.id)).toEqual(['ver_2']);
    expect(prisma.identityVerification.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({ where: { status: 'FAILED' } }),
    );

    await service.listVerifications();
    expect(prisma.identityVerification.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({ where: undefined }),
    );
  });

  it('pages by asking for one row more than the limit, and caps the limit', async () => {
    const { service, prisma } = setup();

    const firstPage = await service.listVerifications(1);
    expect(firstPage.hasMore).toBe(true);
    expect(firstPage.nextCursor).toBe('ver_1');
    expect(firstPage.verifications).toHaveLength(1);

    const lastPage = await service.listVerifications(5);
    expect(lastPage.hasMore).toBe(false);
    expect(lastPage.nextCursor).toBeNull();
    expect(lastPage.verifications).toHaveLength(3);

    await service.listVerifications(500);
    expect(prisma.identityVerification.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({ take: 101 }),
    );
  });

  it('signs a link to the document only for a manual check', async () => {
    const { service, storage } = setup();
    const { verifications } = await service.listVerifications();

    const manual = verifications.find((row) => row.id === 'ver_3')!;
    expect(manual.documentUrl).toBe('https://cdn.test/verification/user_3/doc.jpg?sig=abc');
    expect(manual.documentSubmittedAt).toBe('2026-10-07T08:00:00.000Z');

    // A DigiLocker check keeps no copy at all, so there is nothing to sign even
    // if someone asked for a link.
    const digilocker = verifications.find((row) => row.id === 'ver_1')!;
    expect(digilocker.documentUrl).toBeNull();
    expect(storage).toBeDefined();
  });

  it('never selects the name on the ID or the supplier reference', async () => {
    const { service, prisma } = setup();
    await service.listVerifications();

    const [args] = prisma.identityVerification.findMany.mock.calls[0]! as [
      { select: Record<string, unknown> },
    ];
    // A support screen answers "verified, or failed and why". The Aadhaar name and
    // the provider reference answer neither, so they must not travel with it.
    expect(args.select).not.toHaveProperty('nameOnId');
    expect(args.select).not.toHaveProperty('providerReference');
  });
});

describe('AdminService.listAdmins', () => {
  it('starts at the first page when the cursor names no administrator', async () => {
    const { service } = setup();

    // A hand-edited or months-old link: the cursor is not an administrator,
    // so the list answers with its first page rather than an empty list.
    const page = await service.listAdmins(20, 'admin_gone');

    expect(page.admins.map((admin) => admin.id)).toEqual(['admin_actor', 'admin_target']);
    expect(page.cursorReset).toBe(true);
  });

  it('maps each administrator to the view, without a password hash', async () => {
    const { service } = setup();
    const { admins, hasMore, nextCursor } = await service.listAdmins();

    expect(hasMore).toBe(false);
    expect(nextCursor).toBeNull();
    expect(admins[0]).toMatchObject({
      id: 'admin_actor',
      email: 'actor@example.com',
      roles: ['SUPER_ADMIN'],
      lastLoginAt: null,
      mfaEnabled: false,
    });
    expect(admins[1]).toMatchObject({ id: 'admin_target', mfaEnabled: true });
    expect(admins[0]!.createdAt).toBe('2026-01-01T00:00:00.000Z');
    // Neither the password hash nor the raw MFA secret may reach the view.
    expect(JSON.stringify(admins)).not.toContain('passwordHash');
    expect(JSON.stringify(admins)).not.toContain('mfaSecret');
  });
});

describe('AdminService.createAdmin', () => {
  it('hashes the password, grants roles and audits the creation', async () => {
    const { service, prisma, audit, assignments } = setup();

    const created = await service.createAdmin(
      {
        email: 'new@example.com',
        name: 'New',
        password: 'a-strong-password',
        roles: ['FINANCE_ADMIN'],
      },
      'admin_actor',
    );

    expect(created.roles).toEqual(['FINANCE_ADMIN']);
    const storedHash = prisma.adminUser.create.mock.calls[0]![0].data.passwordHash as string;
    expect(storedHash).not.toBe('a-strong-password');
    expect(verifyPassword('a-strong-password', storedHash)).toBe(true);
    expect(assignments.some((a) => a.adminId === created.id && a.roleId === 'role_fin')).toBe(true);
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'admin:create', resourceId: created.id }),
    );
  });

  it('rejects an unknown role before creating anything', async () => {
    const { service, prisma } = setup();

    await expect(
      service.createAdmin(
        {
          email: 'new@example.com',
          name: 'New',
          password: 'a-strong-password',
          roles: ['SUPER_ADMIN', 'ADMIN'],
        },
        'admin_actor',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(prisma.adminUser.create).not.toHaveBeenCalled();
  });

  it('turns a duplicate email into a conflict rather than a 500', async () => {
    const { service, prisma } = setup();
    prisma.adminUser.create.mockRejectedValueOnce({ code: 'P2002' });

    await expect(
      service.createAdmin(
        {
          email: 'actor@example.com',
          name: 'New',
          password: 'a-strong-password',
          roles: ['FINANCE_ADMIN'],
        },
        'admin_actor',
      ),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});

describe('AdminService.assignRole', () => {
  it('refuses to change the acting administrator’s own roles', async () => {
    const { service, prisma, audit } = setup();

    await expect(
      service.assignRole('admin_actor', 'FINANCE_ADMIN', 'admin_actor'),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.adminRoleAssignment.create).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('grants the role and audits it', async () => {
    const { service, assignments, audit } = setup();

    await service.assignRole('admin_target', 'MODERATION_ADMIN', 'admin_actor');

    expect(assignments.some((a) => a.adminId === 'admin_target' && a.roleId === 'role_mod')).toBe(
      true,
    );
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'admin:role:grant', resourceId: 'admin_target' }),
    );
  });

  it('is idempotent: re-granting does not write or audit again', async () => {
    const { service, prisma, audit } = setup();

    await service.assignRole('admin_target', 'FINANCE_ADMIN', 'admin_actor');

    expect(prisma.adminRoleAssignment.create).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('rejects a role that is not in the catalogue', async () => {
    const { service } = setup();
    await expect(service.assignRole('admin_target', 'ADMIN', 'admin_actor')).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('reports a missing administrator', async () => {
    const { service } = setup();
    await expect(
      service.assignRole('nobody', 'FINANCE_ADMIN', 'admin_actor'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('AdminService.revokeRole', () => {
  it('refuses to change the acting administrator’s own roles', async () => {
    const { service } = setup();
    await expect(
      service.revokeRole('admin_actor', 'SUPER_ADMIN', 'admin_actor'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('refuses to revoke the last Super Admin', async () => {
    const { service, assignments } = setup();
    await expect(service.revokeRole('admin_target', 'SUPER_ADMIN', 'admin_actor')).rejects.toThrow(
      'last Super Admin',
    );
    // Nothing was removed.
    expect(assignments.some((a) => a.roleId === 'role_super')).toBe(true);
  });

  it('revokes a non-final role and audits it', async () => {
    const { service, assignments, audit } = setup();

    await service.revokeRole('admin_target', 'FINANCE_ADMIN', 'admin_actor');

    expect(assignments.some((a) => a.adminId === 'admin_target' && a.roleId === 'role_fin')).toBe(
      false,
    );
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'admin:role:revoke', resourceId: 'admin_target' }),
    );
  });

  it('reports when the administrator does not hold the role', async () => {
    const { service } = setup();
    await expect(
      service.revokeRole('admin_actor', 'FINANCE_ADMIN', 'admin_target'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('AdminService.resetMfa', () => {
  it('clears another administrator’s second factor and audits it', async () => {
    const { service, audit, admins } = setup();

    const result = await service.resetMfa('admin_target', 'admin_actor');

    expect(result.mfaEnabled).toBe(false);
    expect(admins.find((a) => a.id === 'admin_target')!.mfaSecret).toBeNull();
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'admin:mfa:reset', resourceId: 'admin_target' }),
    );
  });

  it('refuses to reset the acting administrator’s own MFA', async () => {
    const { service, audit } = setup();

    await expect(service.resetMfa('admin_actor', 'admin_actor')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('reports a missing administrator', async () => {
    const { service } = setup();
    await expect(service.resetMfa('nobody', 'admin_actor')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('reports when MFA is not enabled for the target', async () => {
    const { service } = setup();
    await expect(service.resetMfa('admin_actor', 'admin_target')).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });
});

describe('AdminService.restoreUser', () => {
  function deleted(overrides: Record<string, unknown> = {}) {
    const { service, prisma, users, profiles, audit } = setup();
    const row = users.find((u) => u.id === 'user_1')! as unknown as Record<string, unknown>;
    Object.assign(row, {
      status: 'DELETED',
      deletedAt: new Date('2026-11-05T19:42:00.000Z'),
      purgeAfter: new Date('2027-05-05T19:42:00.000Z'),
      isAnonymised: false,
      failedLoginCount: 4,
      lockedUntil: new Date('2026-11-06T00:00:00.000Z'),
      ...overrides,
    });
    profiles[0]!.userId = 'user_1';
    profiles[0]!.deletedAt = new Date('2026-11-05T19:42:00.000Z');
    return { service, prisma, users, profiles, audit };
  }

  it('brings back a verified, paid account as ACTIVE and clears the erasure marks', async () => {
    const { service, users, audit } = deleted();

    const result = await service.restoreUser(
      'user_1',
      { reason: 'Deletion was a mistake (F6)' },
      'admin_actor',
    );

    expect(result).toMatchObject({ userId: 'user_1', status: 'ACTIVE' });
    const row = users.find((u) => u.id === 'user_1')! as unknown as Record<string, unknown>;
    expect(row).toMatchObject({
      status: 'ACTIVE',
      deletedAt: null,
      purgeAfter: null,
      deletionRequestedAt: null,
      // A member must not come back locked out of the account they recovered.
      failedLoginCount: 0,
      lockedUntil: null,
    });
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'user:restore',
        resourceId: 'user_1',
        reason: 'Deletion was a mistake (F6)',
      }),
    );
  });

  it('restores an unverified account to PENDING_VERIFICATION, not ACTIVE', async () => {
    // ACTIVE here would hand a member browse access they never earned; the gates
    // the account still fails are exactly what the status has to keep saying.
    const { service, users } = deleted({
      identityVerifiedAt: null,
      setupFeePaidAt: null,
    });

    const result = await service.restoreUser('user_1', { reason: 'x' }, 'admin_actor');

    expect(result.status).toBe('PENDING_VERIFICATION');
    expect(
      (users.find((u) => u.id === 'user_1') as unknown as Record<string, unknown>).status,
    ).toBe('PENDING_VERIFICATION');
  });

  it('un-deletes the profile but leaves its moderation status alone', async () => {
    const { service, profiles } = deleted();

    await service.restoreUser('user_1', { reason: 'x' }, 'admin_actor');

    expect(profiles[0]!.deletedAt).toBeNull();
    // A restoration is not a review decision: an unapproved profile must still be
    // approved through the ordinary queue.
    expect(profiles[0]!.status).toBe('PENDING_REVIEW');
  });

  it('refuses once the retention pass has anonymised the account', async () => {
    const { service, prisma } = deleted({ isAnonymised: true });

    await expect(
      service.restoreUser('user_1', { reason: 'x' }, 'admin_actor'),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it('refuses an account that is not deleted', async () => {
    const { service } = setup();

    await expect(
      service.restoreUser('user_1', { reason: 'x' }, 'admin_actor'),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('reports a missing user', async () => {
    const { service } = setup();

    await expect(
      service.restoreUser('nobody', { reason: 'x' }, 'admin_actor'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('AdminService.changeCategory', () => {
  it('moves the user, clears the review note and audits with the reason', async () => {
    const { service, prisma, audit } = setup();

    const result = await service.changeCategory(
      'user_1',
      { category: 'ABOVE_10CR', reason: 'Documents supplied' },
      'admin_actor',
    );

    expect(result).toEqual({
      userId: 'user_1',
      previousCategory: 'BELOW_2CR',
      networthCategory: 'ABOVE_10CR',
      changedAt: '2026-10-14T12:00:00.000Z',
      changedByAdminId: 'admin_actor',
    });
    expect(prisma.user.update.mock.calls[0]![0].data).toMatchObject({
      networthCategory: 'ABOVE_10CR',
      categoryReviewNote: null,
      categoryChangedByAdminId: 'admin_actor',
    });
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'user:category:change',
        resourceId: 'user_1',
        reason: 'Documents supplied',
      }),
    );
  });

  it('refuses a category that is not a real, discoverable band', async () => {
    const { service, prisma } = setup();

    await expect(
      service.changeCategory('user_1', { category: 'PENDING_REVIEW', reason: 'x' }, 'admin_actor'),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it('refuses a move to the category the user already holds', async () => {
    const { service } = setup();
    await expect(
      service.changeCategory('user_1', { category: 'BELOW_2CR', reason: 'x' }, 'admin_actor'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('reports a missing user', async () => {
    const { service } = setup();
    await expect(
      service.changeCategory('nobody', { category: 'ABOVE_10CR', reason: 'x' }, 'admin_actor'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('AdminService.listPricing', () => {
  it('returns every version, newest first within a band', async () => {
    const { service } = setup();

    await service.publishPricing(
      { category: 'BELOW_2CR', baseAmount: '99.00', gstPercent: 18 },
      'admin_actor',
    );

    const versions = await service.listPricing();

    expect(versions.map((version) => version.version)).toEqual([2, 1]);
    // Exactly one version per band is in force; publishing closes the previous one.
    expect(versions.map((version) => version.effectiveTo === null)).toEqual([true, false]);
    expect(versions[0]).toMatchObject({
      category: 'BELOW_2CR',
      baseAmount: '99.00',
      gstRate: '0.1800',
      effectiveFrom: '2026-10-14T12:00:00.000Z',
    });
  });

  it('answers with an empty list when no price has ever been published', async () => {
    const { service, prisma } = setup();
    prisma.pricingConfig.findMany = async () => [];

    await expect(service.listPricing()).resolves.toEqual([]);
  });
});

describe('AdminService.publishPricing', () => {
  it('closes the active version and opens the next in one transaction', async () => {
    const { service, prisma, audit, pricing } = setup();

    const result = await service.publishPricing(
      { category: 'BELOW_2CR', baseAmount: '99.00', gstPercent: 18 },
      'admin_actor',
    );

    expect(prisma.pricingConfig.update).toHaveBeenCalledWith({
      where: { id: 'price_old' },
      data: { effectiveTo: new Date('2026-10-14T12:00:00.000Z') },
    });
    expect(prisma.pricingConfig.create.mock.calls[0]![0].data).toMatchObject({
      category: 'BELOW_2CR',
      baseAmount: '99.00',
      gstRate: '0.1800',
      version: 2,
      createdByAdminId: 'admin_actor',
    });
    expect(result.version).toBe(2);
    expect(result.gstRate).toBe('0.1800');
    expect(pricing.find((p) => p.id === 'price_old')!.effectiveTo).toEqual(
      new Date('2026-10-14T12:00:00.000Z'),
    );
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'pricing:publish', resourceType: 'PricingConfig' }),
    );
  });

  it('rejects an unknown category before touching pricing', async () => {
    const { service, prisma } = setup();

    await expect(
      service.publishPricing(
        { category: 'NOPE', baseAmount: '1.00', gstPercent: 18 },
        'admin_actor',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.pricingConfig.create).not.toHaveBeenCalled();
  });
});

describe('AdminService.grantUnlock', () => {
  it('records the grant, resolves the owner from the profile and audits it', async () => {
    const { service, prisma, audit } = setup();

    const result = await service.grantUnlock(
      { profileId: 'profile_1', reason: 'Goodwill' },
      'admin_actor',
    );

    expect(prisma.adminGrantAudit.create).toHaveBeenCalledWith({
      data: {
        adminId: 'admin_actor',
        targetUserId: 'user_1',
        targetProfileId: 'profile_1',
        reason: 'Goodwill',
      },
    });
    expect(result).toEqual({
      profileId: 'profile_1',
      targetUserId: 'user_1',
      grantedAt: '2026-10-14T12:00:00.000Z',
      expiresAt: '2026-10-15T12:00:00.000Z',
      reason: 'Goodwill',
    });
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'unlock:grant',
        resourceId: 'profile_1',
        reason: 'Goodwill',
      }),
    );
  });

  it('reports a missing profile', async () => {
    const { service } = setup();
    await expect(
      service.grantUnlock({ profileId: 'nobody', reason: 'x' }, 'admin_actor'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('AdminService.listDataRequests', () => {
  it('starts at the first page when the cursor names no request', async () => {
    const { service } = setup();

    // The same stale link on the data-subject queue: the first page, with the
    // status filter kept, rather than a list that reads as empty.
    const page = await service.listDataRequests(20, 'dr_gone', 'REQUESTED');

    expect(page.requests.map((request) => request.id)).toEqual(['dr_1']);
    expect(page.cursorReset).toBe(true);
  });

  it('lists requests and filters by status', async () => {
    const { service } = setup();

    const all = await service.listDataRequests();
    expect(all.hasMore).toBe(false);
    expect(all.requests[0]).toMatchObject({ id: 'dr_1', type: 'EXPORT', status: 'REQUESTED' });

    const none = await service.listDataRequests(20, undefined, 'COMPLETED');
    expect(none.requests).toEqual([]);
  });
});

describe('AdminService.getUser', () => {
  it('reports the gates, the band and the profile state', async () => {
    const { service } = setup();

    const view = await service.getUser('user_1');

    expect(view).toMatchObject({
      id: 'user_1',
      status: 'ACTIVE',
      networthCategory: 'BELOW_2CR',
      isPhoneVerified: true,
      identityVerifiedAt: '2026-09-05T06:00:00.000Z',
      setupFeePaidAt: '2026-09-05T06:05:00.000Z',
      lastLoginAt: '2026-11-05T06:30:00.000Z',
      deletedAt: null,
      profile: { id: 'profile_1', status: 'APPROVED', visibility: 'ACTIVE' },
    });
  });

  it('carries no profile content beyond its state', async () => {
    const { service } = setup();

    const view = await service.getUser('user_1');

    expect(Object.keys(view.profile ?? {}).sort()).toEqual(['id', 'status', 'visibility']);
  });

  it('reports a missing account as not found', async () => {
    const { service } = setup();

    await expect(service.getUser('user_missing')).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('AdminService.listUsers', () => {
  it('starts at the first page when the cursor names no account', async () => {
    const { service } = setup();

    // A hand-edited or months-old link: the cursor is not an account, so the
    // list answers with its first page rather than claiming no member exists.
    const page = await service.listUsers(20, 'user_gone', 'ACTIVE');

    expect(page.users.map((user) => user.id)).toEqual(['user_1', 'user_2']);
    expect(page.cursorReset).toBe(true);
  });

  it('lists every account, newest first', async () => {
    const { service } = setup();

    const page = await service.listUsers();

    expect(page.users.map((user) => user.id)).toEqual(['user_1', 'user_2', 'user_3']);
    expect(page.hasMore).toBe(false);
  });

  it('filters by lifecycle status', async () => {
    const { service } = setup();

    const suspended = await service.listUsers(20, undefined, 'SUSPENDED');
    expect(suspended.users.map((user) => user.id)).toEqual(['user_3']);

    const active = await service.listUsers(20, undefined, 'ACTIVE');
    expect(active.users.map((user) => user.id)).toEqual(['user_1', 'user_2']);
  });

  it('finds an account by part of its mobile number', async () => {
    const { service } = setup();

    const page = await service.listUsers(20, undefined, undefined, '98765');
    expect(page.users.map((user) => user.id)).toEqual(['user_1']);
  });

  it('finds an account by email regardless of case', async () => {
    const { service } = setup();

    const page = await service.listUsers(20, undefined, undefined, 'ravi@example');
    expect(page.users.map((user) => user.id)).toEqual(['user_2']);
  });

  it('applies the search term and the status filter together', async () => {
    const { service } = setup();

    const page = await service.listUsers(20, undefined, 'SUSPENDED', 'example.com');
    expect(page.users).toEqual([]);
  });
});

describe('AdminService.getDataRequest', () => {
  it('returns the request with its deadline and resolution fields', async () => {
    const { service } = setup();

    const view = await service.getDataRequest('dr_1');

    expect(view).toMatchObject({
      id: 'dr_1',
      userId: 'user_1',
      type: 'EXPORT',
      status: 'REQUESTED',
      dueAt: '2026-10-31T00:00:00.000Z',
      completedAt: null,
      resolutionNotes: null,
    });
  });

  it('reports a missing request as not found', async () => {
    const { service } = setup();

    await expect(service.getDataRequest('dr_missing')).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('AdminService.resolveDataRequest', () => {
  it('completes a request and audits it', async () => {
    const { service, audit } = setup();

    const result = await service.resolveDataRequest('dr_1', { status: 'COMPLETED' }, 'admin_actor');

    expect(result).toMatchObject({
      status: 'COMPLETED',
      completedAt: '2026-10-14T12:00:00.000Z',
      handledByAdminId: 'admin_actor',
    });
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'data_request:resolve', resourceId: 'dr_1' }),
    );
  });

  it('refuses to resolve a request twice', async () => {
    const { service } = setup();
    await service.resolveDataRequest('dr_1', { status: 'COMPLETED' }, 'admin_actor');

    await expect(
      service.resolveDataRequest(
        'dr_1',
        { status: 'REJECTED', resolutionNotes: 'no' },
        'admin_actor',
      ),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('reports a missing request', async () => {
    const { service } = setup();
    await expect(
      service.resolveDataRequest('nobody', { status: 'COMPLETED' }, 'admin_actor'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('AdminService.listReports', () => {
  it('starts at the first page when the cursor names no report', async () => {
    const { service } = setup();

    // A hand-edited or months-old link: the cursor is not a report at all, so
    // the queue answers with its first page instead of an empty list.
    const queue = await service.listReports(20, 'rep_gone');

    expect(queue.reports.map((report) => report.id)).toEqual(['rep_1']);
    expect(queue.cursorReset).toBe(true);
  });

  it('maps the queue and does not leak raw column names', async () => {
    const { service } = setup();

    const { reports, hasMore, nextCursor } = await service.listReports();

    expect(hasMore).toBe(false);
    expect(nextCursor).toBeNull();
    expect(reports[0]).toMatchObject({
      id: 'rep_1',
      status: 'OPEN',
      reason_code: 'FAKE_PROFILE',
      reporter_user_id: 'user_1',
      reported_user_id: 'user_2',
    });
    // The view is snake_case only; a raw column name would mean a spread leaked in.
    expect(JSON.stringify(reports)).not.toContain('reportedUserId');
    expect(JSON.stringify(reports)).not.toContain('reporterId');
  });

  it('filters by status', async () => {
    const { service } = setup();
    const { reports } = await service.listReports(20, undefined, 'DISMISSED');
    expect(reports).toEqual([]);
  });
});

describe('AdminService.getReport', () => {
  it('returns one report', async () => {
    const { service } = setup();
    await expect(service.getReport('rep_1')).resolves.toMatchObject({
      id: 'rep_1',
      status: 'OPEN',
    });
  });

  it('reports a missing report', async () => {
    const { service } = setup();
    await expect(service.getReport('nobody')).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('AdminService.reviewReport', () => {
  it('dismisses a report, records the decision and audits it', async () => {
    const { service, audit, users, reports } = setup();

    const result = await service.reviewReport(
      'rep_1',
      { status: 'DISMISSED', action: 'DISMISS' },
      'admin_actor',
    );

    expect(result).toMatchObject({
      status: 'DISMISSED',
      action_taken: 'DISMISS',
      resolved_at: '2026-10-14T12:00:00.000Z',
      resolved_by_admin_id: 'admin_actor',
    });
    // A dismissal is not a sanction: the reported account is untouched.
    expect(users.find((u) => u.id === 'user_2')!.status).toBe('ACTIVE');
    expect(reports[0]!.status).toBe('DISMISSED');
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'report:review', resourceId: 'rep_1' }),
    );
  });

  it('suspends the reported account on SUSPEND', async () => {
    const { service, audit, users } = setup();

    const result = await service.reviewReport(
      'rep_1',
      { status: 'ACTIONED', action: 'SUSPEND', notes: 'Confirmed fake profile' },
      'admin_actor',
    );

    expect(result).toMatchObject({ status: 'ACTIONED', action_taken: 'SUSPEND' });
    expect(users.find((u) => u.id === 'user_2')!.status).toBe('SUSPENDED');
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'report:review',
        newValue: expect.objectContaining({ suspended: true }),
      }),
    );
  });

  it('records a warning without suspending anyone', async () => {
    const { service, users } = setup();

    await service.reviewReport(
      'rep_1',
      { status: 'ACTIONED', action: 'WARN', notes: 'First warning' },
      'admin_actor',
    );

    expect(users.find((u) => u.id === 'user_2')!.status).toBe('ACTIVE');
  });

  it('tells the reporter action was taken, without saying what', async () => {
    const { service, notifications } = setup();

    await service.reviewReport(
      'rep_1',
      { status: 'ACTIONED', action: 'WARN', notes: 'First warning' },
      'admin_actor',
    );

    expect(notifications.created).toHaveLength(1);
    expect(notifications.created[0]).toMatchObject({
      userId: 'user_1',
      event: NOTIFICATION_EVENTS.REPORT_ACTION_TAKEN,
    });
    // Section 30: the sanction and the review notes are dashboard material.
    expect(JSON.stringify(notifications.created[0])).not.toContain('First warning');
    expect(JSON.stringify(notifications.created[0])).not.toContain('WARN');
  });

  it('tells a suspended member their own outcome, and nobody else', async () => {
    const { service, notifications } = setup();

    await service.reviewReport(
      'rep_1',
      { status: 'ACTIONED', action: 'SUSPEND', notes: 'Confirmed fake profile' },
      'admin_actor',
    );

    expect(notifications.created).toHaveLength(2);
    expect(notifications.created).toContainEqual(
      expect.objectContaining({
        userId: 'user_1',
        event: NOTIFICATION_EVENTS.REPORT_ACTION_TAKEN,
      }),
    );
    expect(notifications.created).toContainEqual(
      expect.objectContaining({
        userId: 'user_2',
        event: NOTIFICATION_EVENTS.ACCOUNT_SUSPENDED,
      }),
    );
  });

  it('says nothing to anyone when the report is dismissed', async () => {
    const { service, notifications } = setup();

    await service.reviewReport('rep_1', { status: 'DISMISSED', action: 'DISMISS' }, 'admin_actor');

    expect(notifications.created).toEqual([]);
  });

  it('leaves an already-deleted account deleted rather than resurrecting it', async () => {
    const { service, audit, users } = setup();
    users.find((u) => u.id === 'user_2')!.status = 'DELETED';

    await service.reviewReport(
      'rep_1',
      { status: 'ACTIONED', action: 'SUSPEND', notes: 'Confirmed fake profile' },
      'admin_actor',
    );

    expect(users.find((u) => u.id === 'user_2')!.status).toBe('DELETED');
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'report:review',
        newValue: expect.objectContaining({ suspended: false }),
      }),
    );
  });

  it('refuses to resolve a report twice', async () => {
    const { service } = setup();
    await service.reviewReport('rep_1', { status: 'DISMISSED', action: 'DISMISS' }, 'admin_actor');

    await expect(
      service.reviewReport(
        'rep_1',
        { status: 'ACTIONED', action: 'SUSPEND', notes: 'changed my mind' },
        'admin_actor',
      ),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('reports a missing report', async () => {
    const { service } = setup();
    await expect(
      service.reviewReport('nobody', { status: 'DISMISSED', action: 'DISMISS' }, 'admin_actor'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('AdminService.listPhotos', () => {
  it('starts at the first page when the photo has left the queue', async () => {
    const { service } = setup();

    // The photo was approved a moment ago, so the row the link named is no
    // longer pending: an empty page is not what the reviewer should see.
    const queue = await service.listPhotos(20, 'photo_gone');

    expect(queue.photos.map((photo) => photo.id)).toEqual(['photo_1']);
    expect(queue.cursorReset).toBe(true);
  });

  it('lists the pending queue with a signed URL and the member it belongs to', async () => {
    const { service } = setup();

    const queue = await service.listPhotos();

    expect(queue.photos).toEqual([
      {
        id: 'photo_1',
        profile_id: 'profile_2',
        profile_name: 'Ravi',
        profile_user_id: 'user_2',
        status: 'PENDING_REVIEW',
        photo_type: 'SINGLE',
        url: 'https://cdn.test/photos/profile_2/1.jpg?sig=abc',
        uploaded_at: '2026-10-01T00:00:00.000Z',
        reviewed_at: null,
        rejection_reason: null,
        reviewed_by_admin_id: null,
      },
    ]);
    expect(queue.hasMore).toBe(false);
    // The first page asked for is the first page: nothing was reset.
    expect(queue.cursorReset).toBe(false);
  });

  it('carries a signed URL rather than the storage key alone', async () => {
    const { service } = setup();

    const queue = await service.listPhotos();

    expect(queue.photos[0]?.url).toContain('sig=');
    expect(queue.photos[0]).not.toHaveProperty('objectKey');
  });

  it('defaults to the photos nobody has decided yet', async () => {
    const { service, photos } = setup();
    photos.push({ ...photos[0]!, id: 'photo_2', status: 'APPROVED' });

    const queue = await service.listPhotos();

    expect(queue.photos.map((p) => p.id)).toEqual(['photo_1']);
  });
});

describe('AdminService.reviewPhoto', () => {
  it('approves a photo and records who decided it', async () => {
    const { service, photos, audit } = setup();

    const result = await service.reviewPhoto('photo_1', { decision: 'APPROVE' }, 'admin_actor');

    expect(result.status).toBe('APPROVED');
    expect(result.reviewed_at).toBe('2026-10-14T12:00:00.000Z');
    expect(result.reviewed_by_admin_id).toBe('admin_actor');
    expect(result.rejection_reason).toBeNull();
    expect(photos[0]!.status).toBe('APPROVED');
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'photo:review',
        resourceId: 'photo_1',
        previousValue: { status: 'PENDING_REVIEW' },
        newValue: expect.objectContaining({ status: 'APPROVED' }),
      }),
    );
  });

  it('keeps the reason on a rejection', async () => {
    const { service, photos } = setup();

    const result = await service.reviewPhoto(
      'photo_1',
      { decision: 'REJECT', rejection_reason: 'Blurry photo' },
      'admin_actor',
    );

    expect(result.status).toBe('REJECTED');
    expect(result.rejection_reason).toBe('Blurry photo');
    expect(photos[0]!.status).toBe('REJECTED');
  });

  it('clears an old reason when a rejected photo is later approved', async () => {
    const { service, photos } = setup();
    photos[0]!.status = 'REJECTED';
    photos[0]!.rejectionReason = 'Blurry photo';

    const result = await service.reviewPhoto('photo_1', { decision: 'APPROVE' }, 'admin_actor');

    expect(result.status).toBe('APPROVED');
    expect(result.rejection_reason).toBeNull();
  });

  it('treats the decision already recorded as done rather than as an error', async () => {
    const { service, audit } = setup();
    await service.reviewPhoto('photo_1', { decision: 'APPROVE' }, 'admin_actor');
    (audit.record as jest.Mock).mockClear();

    const again = await service.reviewPhoto(
      'photo_1',
      { decision: 'APPROVE' },
      'another_moderator',
    );

    expect(again.status).toBe('APPROVED');
    // Nothing changed, so nothing is audited a second time.
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('reports a missing photo', async () => {
    const { service } = setup();
    await expect(
      service.reviewPhoto('nobody', { decision: 'APPROVE' }, 'admin_actor'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('AdminService.listProfiles', () => {
  it('starts at the first page when the cursor has left the queue', async () => {
    const { service, profiles } = setup();
    profiles.push({ ...profiles[0]!, id: 'profile_row_2', userId: 'user_3' });
    // Approving the profile a link points at moves it out of this filter, which
    // is the case the console's own back link creates.
    profiles[0]!.status = 'APPROVED';

    const queue = await service.listProfiles(20, 'profile_row_1', 'PENDING_REVIEW');

    expect(queue.profiles.map((profile) => profile.id)).toEqual(['profile_row_2']);
    expect(queue.cursorReset).toBe(true);
  });

  it('lists the pending queue with a signed photo and the submission time', async () => {
    const { service } = setup();

    const queue = await service.listProfiles();

    expect(queue.profiles).toEqual([
      {
        id: 'profile_row_1',
        user_id: 'user_2',
        name: 'Meera Iyer',
        city: 'Chennai',
        age: 34,
        status: 'PENDING_REVIEW',
        photo_url: 'https://cdn.test/photos/user_2/1.jpg?sig=abc',
        submitted_at: '2026-10-10T09:00:00.000Z',
        reviewed_at: null,
        rejection_reason: null,
      },
    ]);
    expect(queue.hasMore).toBe(false);
  });

  it('serves only profiles in the requested status', async () => {
    const { service, profiles } = setup();
    profiles.push({ ...profiles[0]!, id: 'profile_row_2', status: 'APPROVED' });

    const queue = await service.listProfiles();

    expect(queue.profiles.map((p) => p.id)).toEqual(['profile_row_1']);
  });

  it('does not fail the queue when a photo URL cannot be signed', async () => {
    const { service, storage } = setup();
    storage.presignDownload = async () => {
      throw new Error('bucket unreachable');
    };

    const queue = await service.listProfiles();

    expect(queue.profiles[0]?.photo_url).toBeNull();
  });
});

describe('AdminService.approveProfile', () => {
  it('makes the profile discoverable and records who approved it', async () => {
    const { service, profiles, audit } = setup();

    const view = await service.approveProfile('profile_row_1', 'admin_actor');

    expect(view.status).toBe('APPROVED');
    expect(profiles[0]?.approvedAt).toEqual(new Date('2026-10-14T12:00:00.000Z'));
    expect(profiles[0]?.approvedByAdminId).toBe('admin_actor');
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'profile:approve',
        resourceType: 'Profile',
        resourceId: 'profile_row_1',
        previousValue: { status: 'PENDING_REVIEW' },
      }),
    );
  });

  it('tells the member their profile is live', async () => {
    const { service, notifications } = setup();

    await service.approveProfile('profile_row_1', 'admin_actor');

    expect(notifications.created).toEqual([
      expect.objectContaining({
        userId: 'user_2',
        event: 'PROFILE_APPROVED',
        channel: 'PUSH',
      }),
    ]);
  });

  it('approves twice without a second notification or audit line', async () => {
    const { service, notifications, audit } = setup();
    await service.approveProfile('profile_row_1', 'admin_actor');

    await service.approveProfile('profile_row_1', 'admin_actor');

    expect(notifications.created).toHaveLength(1);
    expect(audit.record).toHaveBeenCalledTimes(1);
  });

  it('refuses a suspended profile', async () => {
    const { service, profiles } = setup();
    profiles[0]!.status = 'SUSPENDED';

    await expect(service.approveProfile('profile_row_1', 'admin_actor')).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('reports a missing profile', async () => {
    const { service } = setup();
    await expect(service.approveProfile('nobody', 'admin_actor')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});

describe('AdminService.rejectProfile', () => {
  it('stores the reason the member will see', async () => {
    const { service, profiles, notifications } = setup();

    const view = await service.rejectProfile(
      'profile_row_1',
      { rejection_reason: 'Photo does not show your face' },
      'admin_actor',
    );

    expect(view.status).toBe('REJECTED');
    expect(view.rejection_reason).toBe('Photo does not show your face');
    expect(profiles[0]?.rejectedAt).toEqual(new Date('2026-10-14T12:00:00.000Z'));
    expect(notifications.created).toEqual([
      expect.objectContaining({
        userId: 'user_2',
        event: 'PROFILE_REJECTED',
        payload: { rejection_reason: 'Photo does not show your face' },
      }),
    ]);
  });

  it('takes a profile back out of discovery', async () => {
    const { service, profiles } = setup();
    profiles[0]!.status = 'APPROVED';

    await service.rejectProfile(
      'profile_row_1',
      { rejection_reason: 'Impersonation' },
      'admin_actor',
    );

    expect(profiles[0]?.status).toBe('REJECTED');
    expect(profiles[0]?.approvedAt).toBeNull();
  });

  it('records the decision and its reason in the audit trail', async () => {
    const { service, audit } = setup();

    await service.rejectProfile('profile_row_1', { rejection_reason: 'Incomplete' }, 'admin_actor');

    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'profile:reject',
        reason: 'Incomplete',
        previousValue: { status: 'PENDING_REVIEW' },
      }),
    );
  });
});

describe('AdminService.suspendProfile', () => {
  it('takes an approved profile out of discovery and keeps the reason', async () => {
    const { service, profiles, audit } = setup();
    profiles[0]!.status = 'APPROVED';

    const view = await service.suspendProfile('profile_row_1', 'Chargeback fraud', 'admin_actor');

    expect(view.status).toBe('SUSPENDED');
    expect(profiles[0]?.status).toBe('SUSPENDED');
    // The reason is the audit column the panel renders, not a field buried in
    // newValue: a suspension nobody can explain is not an auditable decision.
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'profile:suspend',
        resourceType: 'Profile',
        resourceId: 'profile_row_1',
        actorAdminId: 'admin_actor',
        reason: 'Chargeback fraud',
        previousValue: { status: 'APPROVED' },
        newValue: { status: 'SUSPENDED' },
      }),
    );
  });

  it('does not undo the approval, only the visibility', async () => {
    const { service, profiles } = setup();
    profiles[0]!.status = 'APPROVED';
    profiles[0]!.approvedAt = new Date('2026-10-01T00:00:00.000Z');

    await service.suspendProfile('profile_row_1', 'Under review', 'admin_actor');

    // Lifting the suspension later must not send the profile back through the
    // queue: the reviewed content never changed.
    expect(profiles[0]?.approvedAt).toEqual(new Date('2026-10-01T00:00:00.000Z'));
  });

  it('refuses a profile that is already suspended', async () => {
    const { service, profiles, audit } = setup();
    profiles[0]!.status = 'SUSPENDED';

    await expect(
      service.suspendProfile('profile_row_1', 'Twice', 'admin_actor'),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('reports a missing profile', async () => {
    const { service } = setup();
    await expect(
      service.suspendProfile('nobody', 'Missing profile', 'admin_actor'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('AdminService.restoreProfile', () => {
  it('puts a suspended profile back to approved', async () => {
    const { service, profiles, audit } = setup();
    profiles[0]!.status = 'SUSPENDED';

    const view = await service.restoreProfile('profile_row_1', 'Cleared by review', 'admin_actor');

    expect(view.status).toBe('APPROVED');
    expect(profiles[0]?.status).toBe('APPROVED');
    // Its own action: the audit trail has to say a sanction was lifted, not that
    // the profile was suspended a second time.
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'profile:restore',
        resourceType: 'Profile',
        resourceId: 'profile_row_1',
        actorAdminId: 'admin_actor',
        reason: 'Cleared by review',
        previousValue: { status: 'SUSPENDED' },
        newValue: { status: 'APPROVED' },
      }),
    );
  });

  it('is not blocked by the review guard that refuses suspended profiles', async () => {
    const { service, profiles } = setup();
    profiles[0]!.status = 'SUSPENDED';

    // The guard exists so nothing else can "review" a suspended profile; the
    // restore is the one action that has to get past it.
    await expect(
      service.restoreProfile('profile_row_1', 'Lifting it', 'admin_actor'),
    ).resolves.toMatchObject({ status: 'APPROVED' });
  });

  it('refuses a profile that is not suspended', async () => {
    const { service, profiles, audit } = setup();
    profiles[0]!.status = 'APPROVED';

    await expect(
      service.restoreProfile('profile_row_1', 'Nothing to lift', 'admin_actor'),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('reports a missing profile', async () => {
    const { service } = setup();
    await expect(
      service.restoreProfile('nobody', 'Missing profile', 'admin_actor'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('AdminService.setAdminPhone', () => {
  it('stores the number SMS sign-in codes go to, and audits the change', async () => {
    const { service, admins, audit } = setup();

    const view = await service.setAdminPhone('admin_actor', '9876543210', 'admin_actor');

    expect(view.phone).toBe('9876543210');
    expect(admins.find((a) => a.id === 'admin_actor')?.phone).toBe('9876543210');
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'admin:phone:set',
        resourceType: 'AdminUser',
        resourceId: 'admin_actor',
        previousValue: { phone: null },
        newValue: { phone: '9876543210' },
      }),
    );
  });

  it('clears the number, which is the way back for a lost SIM', async () => {
    const { service, admins } = setup();
    admins.find((a) => a.id === 'admin_actor')!.phone = '9876543210';

    const view = await service.setAdminPhone('admin_actor', null, 'admin_other');

    expect(view.phone).toBeNull();
  });

  it('reports a missing administrator', async () => {
    const { service } = setup();
    await expect(
      service.setAdminPhone('nobody', '9876543210', 'admin_actor'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('refuses to switch the factor on in production when SMS cannot be sent', async () => {
    const { build, admins } = setup();
    const production = build({ smsConfigured: false, nodeEnv: 'production' });

    // Turning the factor on while no code can be delivered would strand the
    // administrator at a code screen, so the switch is refused where somebody is
    // looking rather than at the next sign-in.
    await expect(
      production.setAdminPhone('admin_actor', '9876543210', 'admin_actor'),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(admins.find((a) => a.id === 'admin_actor')?.phone).toBeNull();
  });

  it('still allows clearing the number without an SMS provider', async () => {
    const { build, admins } = setup();
    const production = build({ smsConfigured: false, nodeEnv: 'production' });
    admins.find((a) => a.id === 'admin_actor')!.phone = '9876543210';

    const view = await production.setAdminPhone('admin_actor', null, 'admin_actor');

    // The way back must never depend on the thing that is broken.
    expect(view.phone).toBeNull();
  });
});

/**
 * The console edits religion and the sub-caste label, never the community id.
 * Both community columns must still move together: a religion change re-checks
 * the stored value against the new religion's list, and a label edit resolves
 * its matching id.
 */
describe('AdminService.updateProfileDetail community sync', () => {
  function profileRow(overrides: Record<string, unknown> = {}) {
    return {
      id: 'profile_9',
      userId: 'user_3',
      status: 'APPROVED',
      visibility: 'ACTIVE',
      photos: [],
      firstName: 'Asha',
      lastName: null,
      gender: 'FEMALE',
      dateOfBirth: new Date('1992-03-04T00:00:00.000Z'),
      timeOfBirth: null,
      placeOfBirth: null,
      heightCm: null,
      weightKg: null,
      maritalStatus: null,
      physicalStatus: null,
      religion: 'Hindu',
      subCaste: 'Brahmin - Iyer',
      communityId: 'cv_hindu',
      communityValue: { value: 'Brahmin - Iyer' } as { value: string } | null,
      motherTongue: null,
      languagesKnown: [],
      swagotra: null,
      maternalGothra: null,
      rashi: null,
      nakshatra: null,
      gan: null,
      manglikStatus: null,
      educationValue: null,
      professionValue: null,
      employedIn: null,
      company: null,
      annualIncome: null,
      workLocation: null,
      fathersOccupation: null,
      mothersOccupation: null,
      siblings: null,
      familyLocation: null,
      familyDescription: null,
      familyValue: null,
      familyType: null,
      familyStatus: null,
      nativePlace: null,
      brothersCount: null,
      brothersMarriedCount: null,
      sistersCount: null,
      sistersMarriedCount: null,
      foodPreference: null,
      smoking: null,
      drinking: null,
      aboutMe: null,
      hobbies: [],
      favouriteMusic: [],
      sports: [],
      favouriteFood: [],
      country: null,
      state: null,
      district: null,
      city: null,
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      approvedAt: null,
      rejectedAt: null,
      rejectionReason: null,
      updatedAt: new Date('2026-01-02T00:00:00.000Z'),
      ...overrides,
    };
  }

  it('clears both community fields when only the religion changes and the community does not fit', async () => {
    const { service, profiles, prisma } = setup();
    (profiles as unknown as Array<Record<string, unknown>>).push(profileRow());
    prisma.profile.update.mockClear();

    await service.updateProfileDetail(
      'user_3',
      { reason: 'Corrected faith', religion: 'Muslim' },
      'admin_actor',
    );

    const data = prisma.profile.update.mock.calls[0]![0].data as Record<string, unknown>;
    expect(data['religion']).toBe('Muslim');
    expect(data['communityId']).toBeNull();
    expect(data['subCaste']).toBeNull();
  });

  it('keeps both community fields when only the religion changes and the community fits', async () => {
    const { service, profiles, prisma } = setup();
    (profiles as unknown as Array<Record<string, unknown>>).push(
      profileRow({
        subCaste: 'Vokkaliga',
        communityId: 'cv_shared',
        communityValue: { value: 'Vokkaliga' },
      }),
    );
    prisma.profile.update.mockClear();

    await service.updateProfileDetail(
      'user_3',
      { reason: 'Corrected faith', religion: 'Sikh' },
      'admin_actor',
    );

    const data = prisma.profile.update.mock.calls[0]![0].data as Record<string, unknown>;
    expect(data['communityId']).toBe('cv_shared');
    expect(data['subCaste']).toBe('Vokkaliga');
  });

  it('resolves the community id when the console edits the sub-caste', async () => {
    const { service, profiles, prisma } = setup();
    (profiles as unknown as Array<Record<string, unknown>>).push(
      profileRow({ subCaste: null, communityId: null, communityValue: null }),
    );
    prisma.profile.update.mockClear();

    await service.updateProfileDetail(
      'user_3',
      { reason: 'Fixed spelling', sub_caste: 'brahmin - iyer' },
      'admin_actor',
    );

    const data = prisma.profile.update.mock.calls[0]![0].data as Record<string, unknown>;
    expect(data['communityId']).toBe('cv_hindu');
    expect(data['subCaste']).toBe('Brahmin - Iyer');
  });
});
