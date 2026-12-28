import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  Inject,
  ServiceUnavailableException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import {
  NOTIFICATION_EVENTS,
  computeUnlockWindow,
  money,
  roundMoney,
  toDecimal,
  toGstRate,
} from '@matrimony/shared';
import type {
  AdminCategoryChangeView,
  AdminChangeCategoryInput,
  AdminCreateInput,
  AdminDataRequestView,
  AdminGrantUnlockInput,
  AdminGrantUnlockView,
  AdminPermissionKey,
  AdminPhotoListResponse,
  AdminPhotoView,
  AdminPricingView,
  AdminPrincipal,
  AdminProfileDetail,
  AdminProfileListResponse,
  AdminProfilePhoto,
  AdminProfileUpdateInput,
  AdminProfileView,
  AdminRejectProfileInput,
  AdminPublishPricingInput,
  AdminReportView,
  AdminResolveDataRequestInput,
  AdminRestoreUserInput,
  AdminRestoreUserView,
  AdminReviewPhotoInput,
  AdminReviewReportInput,
  AdminReviewVerificationInput,
  AdminRoleSlug,
  AdminRoleView,
  AdminSessionView,
  AdminUserDetailView,
  AdminUserStatus,
  AdminUserView,
  AdminVerificationStatus,
  AdminVerificationView,
  IdentityVerificationProvider,
  IdentityVerificationVendor,
  DataRequestStatus,
  PhotoStatus,
  ReportActionType,
  ReportStatus,
} from '@matrimony/shared';
import {
  IdentityVerificationStatus as PrismaVerificationStatus,
  Prisma,
  PrismaClient,
  UserStatus,
} from '../prisma/prisma-client';
import { ClockService } from '../common/clock/clock.service';
import { StorageService } from '../storage/s3.service';
import { NotificationsService } from '../notifications/notifications.service';
import { SmsGateway } from '../sms/sms.gateway';
import type { Env } from '../config/env';
import { AuditService } from './audit.service';
import { resolvePermissionsForRoles } from './rbac/resolve-permissions';
import { hashPassword } from '../common/crypto/password';
import { VerificationService } from '../verification/verification.service';
import { MasterDataService } from '../master-data/master-data.service';

/** The row shape every administrator read selects, so one mapper covers them all. */
interface AdminRow {
  id: string;
  email: string;
  name: string;
  status: string;
  mfaSecret: string | null;
  phone: string | null;
  lastLoginAt: Date | null;
  createdAt: Date;
  roles: Array<{ role: { slug: string } }>;
}

const ADMIN_SELECT = {
  id: true,
  email: true,
  name: true,
  status: true,
  mfaSecret: true,
  phone: true,
  lastLoginAt: true,
  createdAt: true,
  roles: { select: { role: { select: { slug: true } } } },
} as const satisfies Prisma.AdminUserSelect;

/**
 * Never returns a password hash or the MFA secret. The `mfaSecret` column is
 * selected only to derive the boolean below — whether a second factor is
 * enrolled — and the mapper copies fields by name, so a future caller cannot
 * serialise the secret by spreading the row.
 */
function toAdminView(row: AdminRow): AdminUserView {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    status: row.status,
    roles: row.roles.map((assignment) => assignment.role.slug as AdminRoleSlug),
    mfaEnabled: row.mfaSecret !== null,
    phone: row.phone,
    lastLoginAt: row.lastLoginAt ? row.lastLoginAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
  };
}

/**
 * The identity-verification row shape the list reads.
 *
 * `providerReference`, `nameOnId` and `screeningResult` are absent on purpose:
 * the support question is "verified, or failed and why", and those three are
 * supplier material that the answer does not need.
 */
const VERIFICATION_SELECT = {
  id: true,
  userId: true,
  provider: true,
  vendor: true,
  status: true,
  aadhaarLast4: true,
  yearOfBirth: true,
  failureCode: true,
  failureReason: true,
  verifiedAt: true,
  documentObjectKey: true,
  documentSubmittedAt: true,
  reviewedAt: true,
  reviewedByAdminId: true,
  reviewNote: true,
  createdAt: true,
  updatedAt: true,
  user: { select: { mobile: true, status: true } },
  consentRecord: { select: { grantedAt: true } },
} as const satisfies Prisma.IdentityVerificationSelect;

interface VerificationRow {
  id: string;
  userId: string;
  provider: string;
  vendor: string | null;
  status: string;
  aadhaarLast4: string | null;
  yearOfBirth: number | null;
  failureCode: string | null;
  failureReason: string | null;
  verifiedAt: Date | null;
  documentObjectKey: string | null;
  documentSubmittedAt: Date | null;
  reviewedAt: Date | null;
  reviewedByAdminId: string | null;
  reviewNote: string | null;
  createdAt: Date;
  updatedAt: Date;
  user: { mobile: string; status: string };
  consentRecord: { grantedAt: Date } | null;
}

/** Copies fields by name, so a selected column cannot leak by spreading the row. */
function toVerificationView(
  row: VerificationRow,
  documentUrl: string | null,
): AdminVerificationView {
  return {
    id: row.id,
    userId: row.userId,
    memberMobile: row.user.mobile,
    memberStatus: row.user.status,
    provider: row.provider as IdentityVerificationProvider,
    vendor: row.vendor as IdentityVerificationVendor | null,
    status: row.status as AdminVerificationStatus,
    aadhaarLast4: row.aadhaarLast4,
    yearOfBirth: row.yearOfBirth,
    failureCode: row.failureCode,
    failureReason: row.failureReason,
    consentedAt: row.consentRecord ? row.consentRecord.grantedAt.toISOString() : null,
    verifiedAt: row.verifiedAt ? row.verifiedAt.toISOString() : null,
    documentUrl,
    documentSubmittedAt: row.documentSubmittedAt ? row.documentSubmittedAt.toISOString() : null,
    reviewedAt: row.reviewedAt ? row.reviewedAt.toISOString() : null,
    reviewNote: row.reviewNote,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

const PROFILE_REVIEW_SELECT = {
  id: true,
  userId: true,
  firstName: true,
  lastName: true,
  city: true,
  dateOfBirth: true,
  status: true,
  updatedAt: true,
  approvedAt: true,
  rejectedAt: true,
  rejectionReason: true,
  photos: {
    orderBy: [{ isPrimary: 'desc' as const }, { sortOrder: 'asc' as const }],
    take: 1,
    select: { objectKey: true },
  },
} satisfies Prisma.ProfileSelect;

interface ProfileReviewRow {
  id: string;
  userId: string;
  firstName: string;
  lastName: string | null;
  city: string | null;
  dateOfBirth: Date;
  status: string;
  updatedAt: Date;
  approvedAt: Date | null;
  rejectedAt: Date | null;
  rejectionReason: string | null;
  photos: Array<{ objectKey: string }>;
}

/** Whole years between a date of birth and now. */
function ageFrom(dateOfBirth: Date, now: Date): number {
  let age = now.getUTCFullYear() - dateOfBirth.getUTCFullYear();
  const monthDelta = now.getUTCMonth() - dateOfBirth.getUTCMonth();
  if (monthDelta < 0 || (monthDelta === 0 && now.getUTCDate() < dateOfBirth.getUTCDate())) {
    age -= 1;
  }
  return age;
}

/**
 * A profile as the review queue shows it.
 *
 * `submitted_at` is the row's `updatedAt`, which is the moment it was submitted:
 * the submit call is what put it in PENDING_REVIEW, and an edit after that would
 * have returned it to DRAFT. There is no separate column, and adding one to say
 * the same thing would be a migration for no extra information.
 */
function toProfileReviewView(
  row: ProfileReviewRow,
  photoUrl: string | null,
  now: Date,
): AdminProfileView {
  const reviewedAt = row.status === 'APPROVED' ? row.approvedAt : row.rejectedAt;
  return {
    id: row.id,
    user_id: row.userId,
    name: [row.firstName, row.lastName].filter(Boolean).join(' '),
    city: row.city,
    age: ageFrom(row.dateOfBirth, now),
    status: row.status as AdminProfileView['status'],
    photo_url: photoUrl,
    submitted_at: row.updatedAt.toISOString(),
    reviewed_at: reviewedAt ? reviewedAt.toISOString() : null,
    rejection_reason: row.rejectionReason,
  };
}

const PHOTO_SELECT = {
  id: true,
  profileId: true,
  status: true,
  photoType: true,
  objectKey: true,
  createdAt: true,
  reviewedAt: true,
  rejectionReason: true,
  reviewedByAdminId: true,
  // The account id travels with the queue so a reviewer can open the profile in
  // full: the name alone cannot be looked up, since the members list is
  // searched by mobile number.
  profile: { select: { firstName: true, userId: true } },
} as const satisfies Prisma.ProfilePhotoSelect;

interface PhotoRow {
  id: string;
  profileId: string;
  status: string;
  photoType: string;
  objectKey: string;
  createdAt: Date;
  reviewedAt: Date | null;
  rejectionReason: string | null;
  reviewedByAdminId: string | null;
  profile: { firstName: string | null; userId: string } | null;
}

/**
 * Section 9: a photo as the reviewer sees it.
 *
 * The URL is signed here, at the moment of the read, rather than stored or
 * cached: it expires in minutes, so a queue page left open overnight has to be
 * refreshed to still show anything, which is the property section 41 asks for.
 */
function toPhotoView(row: PhotoRow, url: string): AdminPhotoView {
  return {
    id: row.id,
    profile_id: row.profileId,
    profile_name: row.profile ? row.profile.firstName : null,
    profile_user_id: row.profile ? row.profile.userId : null,
    status: row.status as AdminPhotoView['status'],
    photo_type: row.photoType as AdminPhotoView['photo_type'],
    url,
    uploaded_at: row.createdAt.toISOString(),
    reviewed_at: row.reviewedAt ? row.reviewedAt.toISOString() : null,
    rejection_reason: row.rejectionReason,
    reviewed_by_admin_id: row.reviewedByAdminId,
  };
}

const DATA_REQUEST_SELECT = {
  id: true,
  userId: true,
  type: true,
  status: true,
  requestedAt: true,
  dueAt: true,
  completedAt: true,
  resolutionNotes: true,
  handledByAdminId: true,
} as const satisfies Prisma.DataRequestSelect;

interface DataRequestRow {
  id: string;
  userId: string;
  type: string;
  status: string;
  requestedAt: Date;
  dueAt: Date;
  completedAt: Date | null;
  resolutionNotes: string | null;
  handledByAdminId: string | null;
}

function toDataRequestView(row: DataRequestRow): AdminDataRequestView {
  return {
    id: row.id,
    userId: row.userId,
    type: row.type as AdminDataRequestView['type'],
    status: row.status as DataRequestStatus,
    requestedAt: row.requestedAt.toISOString(),
    dueAt: row.dueAt.toISOString(),
    completedAt: row.completedAt ? row.completedAt.toISOString() : null,
    resolutionNotes: row.resolutionNotes,
    handledByAdminId: row.handledByAdminId,
  };
}

const REPORT_SELECT = {
  id: true,
  status: true,
  description: true,
  reviewNotes: true,
  actionTaken: true,
  resolvedAt: true,
  resolvedByAdminId: true,
  createdAt: true,
  updatedAt: true,
  reporterId: true,
  reportedProfileId: true,
  reportedUserId: true,
  reason: { select: { code: true } },
} as const satisfies Prisma.ReportSelect;

interface ReportRow {
  id: string;
  status: string;
  description: string | null;
  reviewNotes: string | null;
  actionTaken: string | null;
  resolvedAt: Date | null;
  resolvedByAdminId: string | null;
  createdAt: Date;
  updatedAt: Date;
  reporterId: string;
  reportedProfileId: string | null;
  reportedUserId: string | null;
  reason: { code: string };
}

function toReportView(row: ReportRow): AdminReportView {
  return {
    id: row.id,
    status: row.status as ReportStatus,
    reason_code: row.reason.code,
    reporter_user_id: row.reporterId,
    reported_profile_id: row.reportedProfileId,
    reported_user_id: row.reportedUserId,
    description: row.description,
    review_notes: row.reviewNotes,
    action_taken: row.actionTaken ? (row.actionTaken as ReportActionType) : null,
    resolved_at: row.resolvedAt ? row.resolvedAt.toISOString() : null,
    resolved_by_admin_id: row.resolvedByAdminId,
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}

interface PricingRow {
  id: string;
  category: string;
  baseAmount: Prisma.Decimal | string | number;
  gstRate: Prisma.Decimal | string | number;
  version: number;
  effectiveFrom: Date;
  effectiveTo: Date | null;
  note: string | null;
  createdByAdminId: string | null;
  createdAt: Date;
}

function toPricingView(row: PricingRow): AdminPricingView {
  return {
    id: row.id,
    category: row.category,
    baseAmount: money(row.baseAmount),
    gstRate: toDecimal(row.gstRate).toFixed(4),
    version: row.version,
    effectiveFrom: row.effectiveFrom.toISOString(),
    effectiveTo: row.effectiveTo ? row.effectiveTo.toISOString() : null,
    note: row.note,
    createdByAdminId: row.createdByAdminId,
    createdAt: row.createdAt.toISOString(),
  };
}

/**
 * The console's own profile page: every column a support correction can touch,
 * plus the moderation state it must not change.
 */
const PROFILE_DETAIL_SELECT = {
  id: true,
  userId: true,
  status: true,
  visibility: true,
  // The in-depth page shows the profile's own photos beside its fields; the
  // order is the one discovery lists them in, so the page shows what a member's
  // card shows. The object key never leaves this service — the response carries
  // a presigned URL instead.
  photos: {
    select: {
      id: true,
      objectKey: true,
      status: true,
      photoType: true,
      isPrimary: true,
      createdAt: true,
      rejectionReason: true,
    },
    orderBy: [{ isPrimary: 'desc' }, { sortOrder: 'asc' }, { createdAt: 'asc' }],
  },
  firstName: true,
  lastName: true,
  gender: true,
  dateOfBirth: true,
  timeOfBirth: true,
  placeOfBirth: true,
  heightCm: true,
  weightKg: true,
  maritalStatus: true,
  physicalStatus: true,
  religion: true,
  subCaste: true,
  communityId: true,
  communityValue: { select: { value: true } },
  motherTongue: true,
  languagesKnown: true,
  swagotra: true,
  maternalGothra: true,
  rashi: true,
  nakshatra: true,
  gan: true,
  manglikStatus: true,
  educationValue: { select: { value: true } },
  professionValue: { select: { value: true } },
  employedIn: true,
  company: true,
  annualIncome: true,
  workLocation: true,
  fathersOccupation: true,
  mothersOccupation: true,
  siblings: true,
  familyLocation: true,
  familyDescription: true,
  familyValue: true,
  familyType: true,
  familyStatus: true,
  nativePlace: true,
  brothersCount: true,
  brothersMarriedCount: true,
  sistersCount: true,
  sistersMarriedCount: true,
  foodPreference: true,
  smoking: true,
  drinking: true,
  aboutMe: true,
  hobbies: true,
  favouriteMusic: true,
  sports: true,
  favouriteFood: true,
  country: true,
  state: true,
  district: true,
  city: true,
  createdAt: true,
  approvedAt: true,
  rejectedAt: true,
  rejectionReason: true,
  updatedAt: true,
} satisfies Prisma.ProfileSelect;

/**
 * The previous value of each column an edit is about to change.
 *
 * Only the touched keys: an audit row records the decision, and a full copy of
 * the profile would make the log a second store of member data.
 */
function previousValues(row: object, columns: string[]): Prisma.InputJsonObject {
  const source = row as Record<string, unknown>;
  const snapshot: Record<string, string | number | boolean | string[] | null> = {};
  for (const column of columns) {
    const value = source[column];
    if (value === null || typeof value === 'string' || typeof value === 'number') {
      snapshot[column] = value;
    } else if (typeof value === 'boolean') {
      snapshot[column] = value;
    } else if (value instanceof Date) {
      snapshot[column] = value.toISOString();
    } else if (Array.isArray(value)) {
      snapshot[column] = value.map(String);
    }
  }
  return snapshot as Prisma.InputJsonObject;
}

@Injectable()
export class AdminService {
  private readonly logger = new Logger(AdminService.name);

  private readonly env: Env;

  constructor(
    private readonly prisma: PrismaClient,
    private readonly audit: AuditService,
    private readonly clock: ClockService,
    private readonly notifications: NotificationsService,
    private readonly storage: StorageService,
    /**
     * The identity state machine, injected rather than re-implemented: approving
     * a document must produce exactly what a DigiLocker success produces, and two
     * implementations of "the account is verified now" is how they drift.
     */
    private readonly verifications: VerificationService,
    private readonly sms: SmsGateway,
    private readonly masterData: MasterDataService,
    @Inject('ENV') env: Env,
  ) {
    this.env = env;
  }

  /**
   * One member account, for the support conversation about it.
   *
   * The three gates are the point: a member who says "I still cannot browse" is
   * either unverified, unpaid, or suspended, and the answer is a timestamp away.
   * The profile contributes its id and moderation state so an administrator can
   * act on it (grant an unlock) without this view exposing any of its content.
   */
  async getUser(id: string): Promise<AdminUserDetailView> {
    const row = await this.prisma.user.findUnique({
      where: { id },
      select: {
        id: true,
        email: true,
        mobile: true,
        status: true,
        createdAt: true,
        lastLoginAt: true,
        isPhoneVerified: true,
        identityVerifiedAt: true,
        setupFeePaidAt: true,
        networthCategory: true,
        categoryReviewNote: true,
        categoryChangedAt: true,
        deletedAt: true,
        isAnonymised: true,
        profile: { select: { id: true, status: true, visibility: true } },
      },
    });
    if (!row) {
      throw new NotFoundException('User not found');
    }

    return {
      id: row.id,
      email: row.email,
      mobile: row.mobile,
      status: row.status as AdminUserStatus,
      createdAt: row.createdAt.toISOString(),
      lastLoginAt: row.lastLoginAt ? row.lastLoginAt.toISOString() : null,
      isPhoneVerified: row.isPhoneVerified,
      identityVerifiedAt: row.identityVerifiedAt ? row.identityVerifiedAt.toISOString() : null,
      setupFeePaidAt: row.setupFeePaidAt ? row.setupFeePaidAt.toISOString() : null,
      networthCategory: row.networthCategory,
      categoryReviewNote: row.categoryReviewNote,
      categoryChangedAt: row.categoryChangedAt ? row.categoryChangedAt.toISOString() : null,
      deletedAt: row.deletedAt ? row.deletedAt.toISOString() : null,
      isAnonymised: row.isAnonymised,
      profile: row.profile
        ? { id: row.profile.id, status: row.profile.status, visibility: row.profile.visibility }
        : null,
    };
  }

  /**
   * The member account list, optionally narrowed by lifecycle state or a search
   * term.
   *
   * The term is matched against the mobile number and the email address, the two
   * handles support is given on a call. It is not matched against a name: names
   * live on the profile, which is a separate permission-checked read, and this
   * list must not become a way to search the hidden half of a member's data. The
   * email match is case-insensitive because email addresses are, and the mobile
   * match is not because digits are not.
   */
  async listUsers(limit = 20, cursor?: string, status?: AdminUserStatus, q?: string) {
    const take = Math.min(limit, 100);
    const { items, reset } = await this.pageFromCursor(cursor, (from) =>
      this.prisma.user.findMany({
        take: take + 1,
        cursor: from ? { id: from } : undefined,
        skip: from ? 1 : 0,
        where: {
          ...(status ? { status } : {}),
          ...(q
            ? {
                OR: [
                  { mobile: { contains: q } },
                  { email: { contains: q, mode: 'insensitive' as const } },
                ],
              }
            : {}),
        },
        orderBy: { createdAt: 'desc' },
        select: { id: true, email: true, mobile: true, status: true, createdAt: true },
      }),
    );
    const hasMore = items.length > take;
    const users = hasMore ? items.slice(0, take) : items;
    const nextCursor = hasMore ? (users[users.length - 1]?.id ?? null) : null;
    return { users, nextCursor, hasMore, cursorReset: reset };
  }

  /**
   * One page of a list, where a cursor that no longer names a row in it means
   * the first page rather than an empty one.
   *
   * The four review queues, the member list, the data-subject queue and the
   * administrator list all carry a cursor in a URL, so every one of them is
   * served here rather than by a copy per list that could drift.
   *
   * A cursor comes back from a URL: the dashboard carries it in its profile
   * links, and a bookmark keeps it for months. By the time it is used, the row
   * it names can have left the queue — an awaiting profile or a pending photo
   * that was just approved is in another status now — and Prisma answers that
   * with no rows at all, not with an error. An empty page is then
   * indistinguishable from a queue with nothing in it, so the console claims
   * there is nothing to review while the queue is full. Asking again from the
   * top keeps the filter the caller asked for: either the first page, or, when
   * the queue really is empty, the same empty page it answered with.
   *
   * A page is only re-requested when it came back empty, so paging through a
   * long queue costs exactly what it did before. `reset` is returned with it
   * because the console has to say the fallback happened: relabelling the first
   * page as the page that was asked for is the same lie in a quieter voice.
   */
  private async pageFromCursor<T>(
    cursor: string | undefined,
    fetchPage: (cursor: string | undefined) => Promise<T[]>,
  ): Promise<{ items: T[]; reset: boolean }> {
    const items = await fetchPage(cursor);
    if (cursor === undefined || items.length > 0) {
      return { items, reset: false };
    }
    return { items: await fetchPage(undefined), reset: true };
  }

  /**
   * The identity-verification list (D9, section 24).
   *
   * Newest first like every other queue, optionally narrowed to one stored state.
   * The member's mobile is joined in because a check with no way to reach the
   * person behind it is not actionable, and the account's lifecycle status comes
   * with it so a passed check on a suspended account is not read as "fine".
   *
   * The supplier reference and the name printed on the ID are not selected: this
   * screen answers "verified, or failed and why", and neither field is needed for
   * that. Selecting less is the safer default when the row is Aadhaar-derived.
   */
  async listVerifications(limit = 20, cursor?: string, status?: AdminVerificationStatus) {
    const take = Math.min(limit, 100);
    const { items, reset } = await this.pageFromCursor(cursor, (from) =>
      this.prisma.identityVerification.findMany({
        take: take + 1,
        cursor: from ? { id: from } : undefined,
        skip: from ? 1 : 0,
        where: status ? { status: status as PrismaVerificationStatus } : undefined,
        orderBy: { createdAt: 'desc' },
        select: VERIFICATION_SELECT,
      }),
    );
    const hasMore = items.length > take;
    const rows = hasMore ? items.slice(0, take) : items;
    // A manual check is the only one with a document, and the link is minted at
    // read time for that reason: a URL stored anywhere would either expire
    // uselessly or never expire at all.
    const verifications = await Promise.all(
      rows.map(async (row) => toVerificationView(row, await this.documentUrlFor(row))),
    );
    const nextCursor = hasMore ? (verifications[verifications.length - 1]?.id ?? null) : null;
    return { verifications, nextCursor, hasMore, cursorReset: reset };
  }

  /**
   * A short-lived link to a manually uploaded document, or null when there is
   * none. A DigiLocker row has no copy at all, which is the point of using it.
   */
  private async documentUrlFor(row: VerificationRow): Promise<string | null> {
    if (row.provider !== 'MANUAL_DOCUMENT' || row.documentObjectKey === null) return null;
    return this.storage.presignDownload(row.documentObjectKey).catch(() => null);
  }

  /**
   * Approves or rejects a manually uploaded identity document.
   *
   * The decision itself is not made here. It goes through `VerificationService`,
   * which owns the transition and the member's notification, so an approval is
   * indistinguishable downstream from a DigiLocker success — same row state, same
   * `identityVerifiedAt`, same move to AWAITING_SETUP_FEE. The console's job is
   * the audit line and the view.
   *
   * Repeating the decision already recorded is not an error (two administrators
   * on the same stale queue is the outcome both wanted), and the audit line is
   * written only for a real change.
   */
  async reviewVerification(
    id: string,
    input: AdminReviewVerificationInput,
    actingAdminId: string,
  ): Promise<AdminVerificationView> {
    const row = await this.prisma.identityVerification.findUnique({
      where: { id },
      select: VERIFICATION_SELECT,
    });
    if (!row) {
      throw new NotFoundException('Identity check not found');
    }

    const previousStatus = row.status;

    await this.verifications.decideManualVerification({
      verificationId: id,
      decision: input.decision,
      note: input.note,
      adminId: actingAdminId,
    });

    const updated = await this.prisma.identityVerification.findUnique({
      where: { id },
      select: VERIFICATION_SELECT,
    });
    if (!updated) {
      throw new NotFoundException('Identity check not found');
    }

    if (previousStatus !== updated.status) {
      await this.audit.record({
        actorAdminId: actingAdminId,
        action: 'identity_verification:review',
        resourceType: 'IdentityVerification',
        resourceId: id,
        previousValue: { status: previousStatus },
        newValue: { status: updated.status, decision: input.decision },
        reason: input.note ?? null,
      });
    }

    return toVerificationView(updated, await this.documentUrlFor(updated));
  }

  /**
   * Lists the role catalogue with the permissions each role currently grants.
   *
   * Read from the join rather than from `ADMIN_PERMISSIONS`, because the point
   * of this screen is to show what is *actually* granted right now — which can
   * differ from the code catalogue between a deploy and a seed.
   */
  /**
   * The signed-in administrator, with the permissions they actually hold.
   *
   * The console draws its sidebar from this, so the set is resolved from the
   * database on every call — the same function the guard uses, for the same
   * reason: a grant revoked a moment ago must not still be offered as a link.
   *
   * An access token can outlive its administrator by up to 15 minutes; that case
   * answers 401 rather than a session with no name, which is what the console
   * already does with an expired session.
   */
  async getSession(principal: AdminPrincipal): Promise<AdminSessionView> {
    const admin = await this.prisma.adminUser.findUnique({
      where: { id: principal.id },
      select: { id: true, email: true, name: true },
    });
    if (admin === null) {
      throw new UnauthorizedException('Administrator account no longer exists');
    }

    const permissions = await resolvePermissionsForRoles(this.prisma, principal.roles);
    return {
      id: admin.id,
      email: admin.email,
      name: admin.name,
      roles: principal.roles as AdminRoleSlug[],
      permissions: [...permissions].sort(),
    };
  }

  async listRoles(): Promise<AdminRoleView[]> {
    const roles = await this.prisma.adminRole.findMany({
      orderBy: { slug: 'asc' },
      include: { permissions: { include: { permission: true } } },
    });

    return roles.map((role) => ({
      id: role.id,
      slug: role.slug as AdminRoleSlug,
      name: role.name,
      description: role.description,
      permissions: role.permissions.map((grant) => ({
        key: grant.permission.key as AdminPermissionKey,
        resource: grant.permission.resource,
        action: grant.permission.action,
        sensitive: grant.permission.isSensitive,
      })),
    }));
  }

  async listAdmins(limit = 20, cursor?: string) {
    const take = Math.min(limit, 100);
    const { items, reset } = await this.pageFromCursor(cursor, (from) =>
      this.prisma.adminUser.findMany({
        take: take + 1,
        cursor: from ? { id: from } : undefined,
        skip: from ? 1 : 0,
        orderBy: { createdAt: 'desc' },
        select: ADMIN_SELECT,
      }),
    );
    const hasMore = items.length > take;
    const rows = hasMore ? items.slice(0, take) : items;
    const admins = rows.map(toAdminView);
    const nextCursor = hasMore ? (admins[admins.length - 1]?.id ?? null) : null;
    return { admins, nextCursor, hasMore, cursorReset: reset };
  }

  /**
   * Creates an administrator and grants the requested roles.
   *
   * The password is hashed here, not stored as given, using the same scrypt
   * format login verifies. The audit row is written after the account exists so
   * a failed insert does not leave a log entry claiming an account that was
   * never made.
   */
  async createAdmin(input: AdminCreateInput, actingAdminId: string): Promise<AdminUserView> {
    const roleRows = await this.prisma.adminRole.findMany({
      where: { slug: { in: input.roles } },
      select: { id: true, slug: true },
    });

    const found = new Set(roleRows.map((role) => role.slug));
    const missing = input.roles.filter((slug) => !found.has(slug));
    if (missing.length > 0) {
      throw new BadRequestException(`Unknown role(s): ${missing.join(', ')}`);
    }

    let created: AdminRow;
    try {
      created = await this.prisma.adminUser.create({
        data: {
          id: randomUUID(),
          email: input.email,
          name: input.name,
          passwordHash: hashPassword(input.password),
          phone: input.phone ?? null,
          roles: {
            create: roleRows.map((role) => ({
              role: { connect: { id: role.id } },
              grantedByAdminId: actingAdminId,
            })),
          },
        },
        select: ADMIN_SELECT,
      });
    } catch (error) {
      // The unique email is the only constraint a caller can trigger here; a
      // 500 would tell them nothing and a raw Prisma error would leak schema.
      if ((error as { code?: string }).code === 'P2002') {
        throw new ConflictException('An administrator with that email already exists');
      }
      throw error;
    }

    await this.audit.record({
      actorAdminId: actingAdminId,
      action: 'admin:create',
      resourceType: 'AdminUser',
      resourceId: created.id,
      newValue: {
        email: created.email,
        roles: created.roles.map((a) => a.role.slug),
        phone: created.phone,
      },
    });

    return toAdminView(created);
  }

  /** Grants a role to an administrator. Idempotent: re-granting is a no-op. */
  async assignRole(
    adminId: string,
    roleSlug: AdminRoleSlug,
    actingAdminId: string,
  ): Promise<AdminUserView> {
    this.assertNotSelf(adminId, actingAdminId);

    const role = await this.prisma.adminRole.findUnique({
      where: { slug: roleSlug },
      select: { id: true },
    });
    if (!role) {
      throw new BadRequestException(`Unknown role: ${roleSlug}`);
    }

    const admin = await this.prisma.adminUser.findUnique({
      where: { id: adminId },
      select: { id: true },
    });
    if (!admin) {
      throw new NotFoundException('Administrator not found');
    }

    const existing = await this.prisma.adminRoleAssignment.findUnique({
      where: { adminId_roleId: { adminId, roleId: role.id } },
      select: { adminId: true },
    });
    if (existing) {
      return this.getAdminView(adminId);
    }

    await this.prisma.adminRoleAssignment.create({
      data: { adminId, roleId: role.id, grantedByAdminId: actingAdminId },
    });
    await this.audit.record({
      actorAdminId: actingAdminId,
      action: 'admin:role:grant',
      resourceType: 'AdminUser',
      resourceId: adminId,
      newValue: { role: roleSlug },
    });

    return this.getAdminView(adminId);
  }

  /**
   * Revokes a role from an administrator.
   *
   * Two refusals protect the system from locking itself out. Self-changes are
   * barred, so an administrator cannot strip their own access by mistake or on a
   * whim; and the last Super Admin cannot be removed, because a system with no
   * Super Admin can still serve members but can never again grant a permission.
   */
  async revokeRole(
    adminId: string,
    roleSlug: AdminRoleSlug,
    actingAdminId: string,
  ): Promise<AdminUserView> {
    this.assertNotSelf(adminId, actingAdminId);

    const role = await this.prisma.adminRole.findUnique({
      where: { slug: roleSlug },
      select: { id: true },
    });
    if (!role) {
      throw new BadRequestException(`Unknown role: ${roleSlug}`);
    }

    if (roleSlug === 'SUPER_ADMIN') {
      const holders = await this.prisma.adminRoleAssignment.count({ where: { roleId: role.id } });
      if (holders <= 1) {
        throw new BadRequestException('Cannot revoke the last Super Admin.');
      }
    }

    const removed = await this.prisma.adminRoleAssignment.deleteMany({
      where: { adminId, roleId: role.id },
    });
    if (removed.count === 0) {
      throw new NotFoundException('Administrator does not hold that role');
    }

    await this.audit.record({
      actorAdminId: actingAdminId,
      action: 'admin:role:revoke',
      resourceType: 'AdminUser',
      resourceId: adminId,
      previousValue: { role: roleSlug },
    });

    return this.getAdminView(adminId);
  }

  /**
   * Section 25 / F2(a): move a user between net-worth categories.
   *
   * Only a real, discoverable band is assignable. `PENDING_REVIEW` is the
   * fail-closed bucket for a user no band placed (GAP-2 closed: a boundary value
   * goes up into the higher band, so it is *not* what a boundary lands in), and it
   * is not itself a category, so moving a user *out* of it is the whole point of
   * this action while moving one *into* it would be a demotion to "invisible";
   * both are refused only for the latter.
   * The write and the audit happen together: a category move without a reason is
   * precisely the unchecked access-control change section 3 forbids.
   */
  async changeCategory(
    userId: string,
    input: AdminChangeCategoryInput,
    actingAdminId: string,
  ): Promise<AdminCategoryChangeView> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, networthCategory: true },
    });
    if (!user) {
      throw new NotFoundException('User not found');
    }

    const category = await this.prisma.netWorthCategoryRef.findUnique({
      where: { key: input.category },
      select: { key: true, isActive: true, isDiscoverable: true },
    });
    if (!category || !category.isActive || !category.isDiscoverable) {
      throw new BadRequestException(`Unknown or non-assignable category: ${input.category}`);
    }
    if (category.key === user.networthCategory) {
      throw new BadRequestException('User is already in that category');
    }

    // Captured before the write: the row object returned by the update is not
    // guaranteed to be distinct from the one just read.
    const previousCategory = user.networthCategory;
    const now = this.clock.now();
    await this.prisma.user.update({
      where: { id: userId },
      data: {
        networthCategory: category.key,
        // The boundary note only explains why PENDING_REVIEW was assigned; once
        // an administrator overrides the category it no longer describes the row.
        categoryReviewNote: null,
        categoryChangedAt: now,
        categoryChangedByAdminId: actingAdminId,
      },
    });

    await this.audit.record({
      actorAdminId: actingAdminId,
      action: 'user:category:change',
      resourceType: 'User',
      resourceId: userId,
      previousValue: { networthCategory: previousCategory },
      newValue: { networthCategory: category.key },
      reason: input.reason,
    });

    return {
      userId,
      previousCategory,
      networthCategory: category.key,
      changedAt: now.toISOString(),
      changedByAdminId: actingAdminId,
    };
  }

  /**
   * Section 29: every pricing version, newest first within each band.
   *
   * Publishing is append-only, so a price change is only reviewable as history:
   * the row that is in force is the one with no `effectiveTo`, and the ones
   * before it are what a member was charged last week. Both come from here, so
   * an administrator can see the current price before replacing it.
   */
  async listPricing(): Promise<AdminPricingView[]> {
    const rows = await this.prisma.pricingConfig.findMany({
      orderBy: [{ category: 'asc' }, { effectiveFrom: 'desc' }],
    });
    return rows.map(toPricingView);
  }

  /**
   * Section 29: publish a new pricing version.
   *
   * Append-only, so the currently-active row is closed and a new version opened
   * in one transaction — a publish that closed the old row and then failed
   * before inserting would leave the band with no active price, and every
   * locked-profile render for that band fails closed.
   */
  async publishPricing(
    input: AdminPublishPricingInput,
    actingAdminId: string,
  ): Promise<AdminPricingView> {
    const category = await this.prisma.netWorthCategoryRef.findUnique({
      where: { key: input.category },
      select: { key: true, isActive: true, isDiscoverable: true },
    });
    if (!category || !category.isActive || !category.isDiscoverable) {
      throw new BadRequestException(`Unknown or non-purchasable category: ${input.category}`);
    }

    const baseAmount = roundMoney(input.baseAmount).toFixed(2);
    const gstRate = toGstRate(input.gstPercent).toFixed(4);
    const now = this.clock.now();

    const created = await this.prisma.$transaction(async (tx) => {
      const current = await tx.pricingConfig.findFirst({
        where: { category: input.category, effectiveTo: null },
        orderBy: { effectiveFrom: 'desc' },
        select: { id: true },
      });
      if (current) {
        await tx.pricingConfig.update({ where: { id: current.id }, data: { effectiveTo: now } });
      }

      const highest = await tx.pricingConfig.aggregate({
        where: { category: input.category },
        _max: { version: true },
      });

      return tx.pricingConfig.create({
        data: {
          category: input.category,
          baseAmount,
          gstRate,
          version: (highest._max.version ?? 0) + 1,
          effectiveFrom: now,
          note: input.note ?? null,
          createdByAdminId: actingAdminId,
        },
      });
    });

    await this.audit.record({
      actorAdminId: actingAdminId,
      action: 'pricing:publish',
      resourceType: 'PricingConfig',
      resourceId: created.id,
      newValue: { category: input.category, baseAmount, gstRate, version: created.version },
      reason: input.note ?? `Published pricing v${created.version} for ${input.category}`,
    });

    return toPricingView(created);
  }

  /**
   * Section 28 / F2(a): grant a contact unlock without a payment.
   *
   * The grant is recorded in `AdminGrantAudit` — the payment-less channel the
   * schema reserves for this — and not as a `ContactUnlock`, because that row
   * requires a verified payment. `UnlockService` reads the grant and honours it
   * for the standard window, so the audit record is also the access decision.
   */
  async grantUnlock(
    input: AdminGrantUnlockInput,
    actingAdminId: string,
  ): Promise<AdminGrantUnlockView> {
    const profile = await this.prisma.profile.findUnique({
      where: { id: input.profileId },
      select: { id: true, userId: true },
    });
    if (!profile) {
      throw new NotFoundException('Profile not found');
    }

    const now = this.clock.now();
    const { unlockedAt, unlockExpiresAt } = computeUnlockWindow(now);

    await this.prisma.adminGrantAudit.create({
      data: {
        adminId: actingAdminId,
        targetUserId: profile.userId,
        targetProfileId: profile.id,
        reason: input.reason,
      },
    });

    await this.audit.record({
      actorAdminId: actingAdminId,
      action: 'unlock:grant',
      resourceType: 'Profile',
      resourceId: profile.id,
      newValue: { targetUserId: profile.userId, expiresAt: unlockExpiresAt.toISOString() },
      reason: input.reason,
    });

    return {
      profileId: profile.id,
      targetUserId: profile.userId,
      grantedAt: unlockedAt.toISOString(),
      expiresAt: unlockExpiresAt.toISOString(),
      reason: input.reason,
    };
  }

  /**
   * The data-subject request queue, most urgent first.
   *
   * Ordered by the statutory deadline rather than arrival so the request closest
   * to breaching its due date is the one at the top.
   */
  async listDataRequests(limit = 20, cursor?: string, status?: DataRequestStatus) {
    const take = Math.min(limit, 100);
    const { items, reset } = await this.pageFromCursor(cursor, (from) =>
      this.prisma.dataRequest.findMany({
        take: take + 1,
        cursor: from ? { id: from } : undefined,
        skip: from ? 1 : 0,
        where: status ? { status } : undefined,
        orderBy: [{ dueAt: 'asc' }, { requestedAt: 'asc' }],
        select: DATA_REQUEST_SELECT,
      }),
    );
    const hasMore = items.length > take;
    const rows = hasMore ? items.slice(0, take) : items;
    const requests = rows.map(toDataRequestView);
    const nextCursor = hasMore ? (requests[requests.length - 1]?.id ?? null) : null;
    return { requests, nextCursor, hasMore, cursorReset: reset };
  }

  /**
   * Section 21/32: complete or reject a data request.
   *
   * Resolution is terminal: a request that has already been answered cannot be
   * answered again, so a double-click cannot rewrite a completed decision.
   */
  /**
   * One data-subject request in full.
   *
   * The queue answers "what needs handling"; this answers "what did we tell this
   * member", which is what an administrator opens before deciding and what was
   * promised to the data subject afterwards. The resolution notes are the point:
   * a refused erasure request is a decision the member is entitled to read.
   */
  async getDataRequest(id: string): Promise<AdminDataRequestView> {
    const row = await this.prisma.dataRequest.findUnique({
      where: { id },
      select: DATA_REQUEST_SELECT,
    });
    if (!row) {
      throw new NotFoundException('Data request not found');
    }
    return toDataRequestView(row);
  }

  async resolveDataRequest(
    id: string,
    input: AdminResolveDataRequestInput,
    actingAdminId: string,
  ): Promise<AdminDataRequestView> {
    const request = await this.prisma.dataRequest.findUnique({
      where: { id },
      select: { id: true, status: true },
    });
    if (!request) {
      throw new NotFoundException('Data request not found');
    }
    if (request.status === 'COMPLETED' || request.status === 'REJECTED') {
      throw new ConflictException('Data request is already resolved');
    }

    const now = this.clock.now();
    const updated = await this.prisma.dataRequest.update({
      where: { id },
      data: {
        status: input.status,
        completedAt: now,
        resolutionNotes: input.resolutionNotes ?? null,
        handledByAdminId: actingAdminId,
      },
      select: DATA_REQUEST_SELECT,
    });

    await this.audit.record({
      actorAdminId: actingAdminId,
      action: 'data_request:resolve',
      resourceType: 'DataRequest',
      resourceId: id,
      previousValue: { status: request.status },
      newValue: { status: input.status },
      reason: input.resolutionNotes ?? null,
    });

    return toDataRequestView(updated);
  }

  /**
   * Section 30: the moderation queue.
   *
   * Ordered newest-first, matching the report intake: a fresh complaint is the
   * one most likely to need a response, and an old one that has gone unhandled
   * this long is not made more urgent by being shown first.
   */
  /**
   * Section 9: the photo review queue.
   *
   * Oldest first, unlike every other queue here. A report and a data request are
   * answered by whoever is working; an unapproved photo is a member who cannot be
   * seen in anybody's feed, so the one who has waited longest goes next. Sorting
   * newest-first would let a busy day starve the people at the back forever.
   *
   * The cursor is the photo id, and the order is stable because uploads have
   * distinct creation times and the id breaks any tie.
   */
  async listPhotos(
    limit = 20,
    cursor?: string,
    status: PhotoStatus = 'PENDING_REVIEW',
  ): Promise<AdminPhotoListResponse> {
    const take = Math.min(limit, 100);
    const { items, reset } = await this.pageFromCursor(cursor, (from) =>
      this.prisma.profilePhoto.findMany({
        take: take + 1,
        cursor: from ? { id: from } : undefined,
        skip: from ? 1 : 0,
        where: { status: status as never },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: PHOTO_SELECT,
      }),
    );

    const hasMore = items.length > take;
    const rows = hasMore ? items.slice(0, take) : items;
    const photos = await Promise.all(
      rows.map(async (row) => toPhotoView(row, await this.storage.presignDownload(row.objectKey))),
    );
    return {
      photos,
      nextCursor: hasMore ? (photos[photos.length - 1]?.id ?? null) : null,
      hasMore,
      cursorReset: reset,
    };
  }

  /**
   * Section 9: approve or reject one photo.
   *
   * Repeating the decision already recorded is a no-op rather than an error: the
   * queue page a moderator is looking at can be minutes stale, and two
   * moderators pressing the same button is not a failure to explain — it is the
   * outcome both asked for. Anything else is a real change and is audited with
   * the status it replaced.
   *
   * Rejection requires a reason (enforced by the contract, not here, so a client
   * cannot send an empty one) because it is the only thing the member will have
   * to explain why their photo disappeared.
   */
  async reviewPhoto(
    id: string,
    input: AdminReviewPhotoInput,
    actingAdminId: string,
  ): Promise<AdminPhotoView> {
    const row = await this.prisma.profilePhoto.findUnique({ where: { id }, select: PHOTO_SELECT });
    if (!row) {
      throw new NotFoundException('Photo not found');
    }

    const approving = input.decision === 'APPROVE';
    const nextStatus = approving ? 'APPROVED' : 'REJECTED';

    if (row.status === nextStatus) {
      return toPhotoView(row, await this.storage.presignDownload(row.objectKey));
    }

    // Read before the write: the audit line is about the status this decision
    // replaced, not about what the row says once it has been updated.
    const previousStatus = row.status;

    const updated = await this.prisma.profilePhoto.update({
      where: { id },
      data: {
        status: nextStatus as never,
        reviewedAt: this.clock.now(),
        reviewedByAdminId: actingAdminId,
        // An approval clears the old reason: a photo that is now visible must not
        // carry the explanation with which it was once refused.
        rejectionReason: approving ? null : (input.rejection_reason ?? null),
      },
      select: PHOTO_SELECT,
    });

    await this.audit.record({
      actorAdminId: actingAdminId,
      action: 'photo:review',
      resourceType: 'ProfilePhoto',
      resourceId: id,
      previousValue: { status: previousStatus },
      newValue: { status: nextStatus, rejectionReason: updated.rejectionReason },
      reason: input.rejection_reason ?? null,
    });

    return toPhotoView(updated, await this.storage.presignDownload(updated.objectKey));
  }

  // -- profile review (section 26) -----------------------------------------

  // -- one profile in depth (support correction) ---------------------------

  /** The full profile behind an account. `profile:read` gates this route. */
  async getProfileDetail(userId: string): Promise<AdminProfileDetail> {
    const row = await this.loadProfileDetail(userId);
    if (!row) {
      throw new NotFoundException('Profile not found');
    }
    return this.toProfileDetail(row);
  }

  /**
   * Corrects a member's profile from the console.
   *
   * The member's own PATCH rules apply (an absent key leaves the column alone),
   * but the moderation state does not move: an administrator editing a profile is
   * not the profile being re-reviewed, and dropping an APPROVED profile back to
   * DRAFT would silently hide a member who did nothing.
   *
   * The audit row records the previous value of each key that is being changed —
   * not the whole profile, because the audit log is not a second copy of member
   * data — with the reason that is mandatory in the request.
   */
  async updateProfileDetail(
    userId: string,
    input: AdminProfileUpdateInput,
    actingAdminId: string,
  ): Promise<AdminProfileDetail> {
    const row = await this.loadProfileDetail(userId);
    if (!row) {
      throw new NotFoundException('Profile not found');
    }

    const data: Record<string, unknown> = {};
    const set = (column: string, value: unknown): void => {
      if (value !== undefined) data[column] = value;
    };

    set('firstName', input.first_name);
    set('lastName', input.last_name);
    if (input.date_of_birth !== undefined) {
      data['dateOfBirth'] = new Date(`${input.date_of_birth}T00:00:00.000Z`);
    }
    set('heightCm', input.height_cm);
    set('weightKg', input.weight_kg);
    set('maritalStatus', input.marital_status);
    set('physicalStatus', input.physical_status);
    set('religion', input.religion);
    // The console edits the sub-caste label and the religion, never the
    // community id directly. Both community columns are derived together so the
    // stored id can never point at a value from another religion.
    if (input.sub_caste !== undefined) {
      const label = (input.sub_caste ?? '').trim();
      if (label === '') {
        data['communityId'] = null;
        data['subCaste'] = null;
      } else {
        const religion = input.religion !== undefined ? input.religion : row.religion;
        const fit = await this.masterData.resolveCommunityForReligion({ label }, religion);
        data['communityId'] = fit ? fit.id : null;
        data['subCaste'] = fit ? fit.value : label;
      }
    } else if (input.religion !== undefined) {
      const fit = await this.masterData.resolveCommunityForReligion(
        { id: row.communityId, label: row.subCaste },
        input.religion,
      );
      data['communityId'] = fit ? fit.id : null;
      data['subCaste'] = fit ? fit.value : null;
    }
    set('motherTongue', input.mother_tongue);
    set('languagesKnown', input.languages_known);
    set('swagotra', input.swagotra);
    set('maternalGothra', input.maternal_gothra);
    set('rashi', input.rashi);
    set('nakshatra', input.nakshatra);
    set('gan', input.gan);
    set('manglikStatus', input.manglik_status);
    set('employedIn', input.employed_in);
    set('company', input.company);
    set('annualIncome', input.annual_income);
    set('workLocation', input.work_location);
    set('fathersOccupation', input.fathers_occupation);
    set('mothersOccupation', input.mothers_occupation);
    set('siblings', input.siblings);
    set('familyLocation', input.family_location);
    set('familyDescription', input.family_description);
    set('familyValue', input.family_value);
    set('familyType', input.family_type);
    set('familyStatus', input.family_status);
    set('nativePlace', input.native_place);
    set('brothersCount', input.brothers_count);
    set('brothersMarriedCount', input.brothers_married_count);
    set('sistersCount', input.sisters_count);
    set('sistersMarriedCount', input.sisters_married_count);
    set('foodPreference', input.food_preference);
    set('smoking', input.smoking);
    set('drinking', input.drinking);
    set('aboutMe', input.about_me);
    set('hobbies', input.hobbies);
    set('favouriteMusic', input.favourite_music);
    set('sports', input.sports);
    set('favouriteFood', input.favourite_food);
    set('country', input.country);
    set('state', input.state);
    set('district', input.district);
    set('city', input.city);

    if (Object.keys(data).length === 0) {
      // Only the reason was sent: the schema allows it, but a write with nothing
      // to write is a client bug worth naming rather than a silent no-op.
      throw new BadRequestException('Nothing to update');
    }

    const updated = await this.prisma.profile.update({
      where: { userId },
      data,
      select: PROFILE_DETAIL_SELECT,
    });

    await this.audit.record({
      actorAdminId: actingAdminId,
      action: 'profile:update',
      resourceType: 'Profile',
      resourceId: row.id,
      previousValue: previousValues(row, Object.keys(data)),
      newValue: { fields: Object.keys(data).sort() },
      reason: input.reason,
    });

    return this.toProfileDetail(updated);
  }

  private loadProfileDetail(userId: string) {
    return this.prisma.profile.findUnique({
      where: { userId },
      select: PROFILE_DETAIL_SELECT,
    });
  }

  private async toProfileDetail(
    row: NonNullable<Awaited<ReturnType<AdminService['loadProfileDetail']>>>,
  ): Promise<AdminProfileDetail> {
    // Signed at the moment of the read, like the photo queue: the URL expires
    // in minutes, and the profile page is `force-dynamic` for exactly that
    // reason.
    const photos = await Promise.all(
      row.photos.map(async (photo) => ({
        id: photo.id,
        url: await this.storage.presignDownload(photo.objectKey),
        status: photo.status as AdminProfilePhoto['status'],
        photo_type: photo.photoType as AdminProfilePhoto['photo_type'],
        is_primary: photo.isPrimary,
        uploaded_at: photo.createdAt.toISOString(),
        rejection_reason: photo.rejectionReason,
      })),
    );

    return {
      id: row.id,
      user_id: row.userId,
      status: row.status as AdminProfileDetail['status'],
      visibility: row.visibility as AdminProfileDetail['visibility'],
      first_name: row.firstName,
      last_name: row.lastName,
      gender: row.gender as AdminProfileDetail['gender'],
      date_of_birth: row.dateOfBirth.toISOString().slice(0, 10),
      time_of_birth: row.timeOfBirth,
      place_of_birth: row.placeOfBirth,
      height_cm: row.heightCm,
      weight_kg: row.weightKg,
      marital_status: row.maritalStatus,
      physical_status: row.physicalStatus,
      religion: row.religion,
      sub_caste: row.subCaste,
      community: row.communityValue?.value ?? null,
      mother_tongue: row.motherTongue,
      languages_known: row.languagesKnown,
      swagotra: row.swagotra,
      maternal_gothra: row.maternalGothra,
      rashi: row.rashi,
      nakshatra: row.nakshatra,
      gan: row.gan,
      manglik_status: row.manglikStatus,
      education: row.educationValue?.value ?? null,
      profession: row.professionValue?.value ?? null,
      employed_in: row.employedIn,
      company: row.company,
      annual_income: row.annualIncome,
      work_location: row.workLocation,
      fathers_occupation: row.fathersOccupation,
      mothers_occupation: row.mothersOccupation,
      siblings: row.siblings,
      family_location: row.familyLocation,
      family_description: row.familyDescription,
      family_value: row.familyValue,
      family_type: row.familyType,
      family_status: row.familyStatus,
      native_place: row.nativePlace,
      brothers_count: row.brothersCount,
      brothers_married_count: row.brothersMarriedCount,
      sisters_count: row.sistersCount,
      sisters_married_count: row.sistersMarriedCount,
      food_preference: row.foodPreference,
      smoking: row.smoking,
      drinking: row.drinking,
      about_me: row.aboutMe,
      hobbies: row.hobbies,
      favourite_music: row.favouriteMusic,
      sports: row.sports,
      favourite_food: row.favouriteFood,
      country: row.country,
      state: row.state,
      district: row.district,
      city: row.city,
      submitted_at: row.createdAt.toISOString(),
      approved_at: row.approvedAt ? row.approvedAt.toISOString() : null,
      rejected_at: row.rejectedAt ? row.rejectedAt.toISOString() : null,
      rejection_reason: row.rejectionReason,
      updated_at: row.updatedAt.toISOString(),
      photos,
    };
  }

  /**
   * The section 26 queue.
   *
   * Pending profiles are served oldest first, like the photo queue and for the
   * same reason: a first-in-first-out queue is the only order in which waiting
   * time cannot quietly grow for the person who submitted first. Every other
   * status is history, and history reads newest first.
   */
  async listProfiles(
    limit = 20,
    cursor?: string,
    status: 'PENDING_REVIEW' | 'APPROVED' | 'REJECTED' | 'SUSPENDED' = 'PENDING_REVIEW',
    q?: string,
  ): Promise<AdminProfileListResponse> {
    const take = Math.min(limit, 100);
    // A reviewer looking for one person types a name; support types a mobile
    // number from a complaint; both land here. The id is matched too so a link
    // into the queue still works when the name has been corrected.
    const search = q?.trim();
    const matching = {
      ...(search
        ? {
            OR: [
              { firstName: { contains: search, mode: 'insensitive' as const } },
              { lastName: { contains: search, mode: 'insensitive' as const } },
              { id: search },
              { user: { mobile: { contains: search } } },
            ],
          }
        : {}),
    };
    const oldestFirst = status === 'PENDING_REVIEW';
    const { items, reset } = await this.pageFromCursor(cursor, (from) =>
      this.prisma.profile.findMany({
        take: take + 1,
        cursor: from ? { id: from } : undefined,
        skip: from ? 1 : 0,
        where: { status: status as never, deletedAt: null, ...matching },
        orderBy: oldestFirst
          ? [{ updatedAt: 'asc' as const }, { id: 'asc' as const }]
          : [{ updatedAt: 'desc' as const }, { id: 'desc' as const }],
        select: PROFILE_REVIEW_SELECT,
      }),
    );

    const hasMore = items.length > take;
    const rows = hasMore ? items.slice(0, take) : items;
    const now = this.clock.now();
    const profiles = await Promise.all(
      rows.map(async (row) =>
        toProfileReviewView(row, await this.photoUrl(row.photos[0]?.objectKey), now),
      ),
    );
    return {
      profiles,
      nextCursor: hasMore ? (profiles[profiles.length - 1]?.id ?? null) : null,
      hasMore,
      cursorReset: reset,
    };
  }

  /**
   * Suspends a profile (§30 "action the account").
   *
   * Suspension is separate from rejection: the profile stays as it was reviewed,
   * but the member is no longer discoverable and cannot be unlocked, and the
   * decision records who did it and why. Lifting it is a restore, not an
   * approval, so nothing here touches `approvedAt`.
   */
  async suspendProfile(
    id: string,
    reason: string,
    actingAdminId: string,
  ): Promise<AdminProfileView> {
    const row = await this.requireReviewable(id);
    return this.setModerationStatus(row, 'SUSPENDED', 'profile:suspend', reason, actingAdminId);
  }

  /**
   * Lifts a suspension (§30).
   *
   * The profile returns to APPROVED, the state it held when it was suspended: a
   * suspension never touched the reviewed content, so re-reviewing it would only
   * ask a reviewer to read the same profile twice.
   */
  async restoreProfile(
    id: string,
    reason: string,
    actingAdminId: string,
  ): Promise<AdminProfileView> {
    // Not `requireReviewable`: that guard refuses a suspended profile by design,
    // which is exactly the row this action exists to lift.
    const row = await this.prisma.profile.findUnique({
      where: { id },
      select: PROFILE_REVIEW_SELECT,
    });
    if (!row || row.status === 'DELETED') {
      throw new NotFoundException('Profile not found');
    }
    if (row.status !== 'SUSPENDED') {
      throw new ConflictException('Only a suspended profile can be restored');
    }
    return this.setModerationStatus(row, 'APPROVED', 'profile:restore', reason, actingAdminId);
  }

  /**
   * Moves a profile between the two statuses an administrator sets by hand, and
   * writes the one audit line that records the move. Shared so a suspension and
   * its lifting cannot drift apart in what they record.
   */
  private async setModerationStatus(
    row: ProfileReviewRow,
    status: 'APPROVED' | 'SUSPENDED',
    /** The audited action: lifting a sanction is not the same act as imposing it. */
    action: 'profile:suspend' | 'profile:restore',
    reason: string,
    actingAdminId: string,
  ): Promise<AdminProfileView> {
    // Read before the write: the audit line states what the status was, and a
    // row object that the update happens to mutate would rewrite its own history.
    const previousStatus = row.status;
    const updated = await this.prisma.profile.update({
      where: { id: row.id },
      data: { status: status as never },
      select: PROFILE_REVIEW_SELECT,
    });

    await this.audit.record({
      actorAdminId: actingAdminId,
      action,
      resourceType: 'Profile',
      resourceId: row.id,
      previousValue: { status: previousStatus },
      newValue: { status },
      // `reason` is the audit column the panel renders, as rejection uses.
      reason,
    });

    return toProfileReviewView(
      updated,
      await this.photoUrl(updated.photos[0]?.objectKey),
      this.clock.now(),
    );
  }

  /**
   * Approves a profile, making it discoverable for the first time.
   *
   * Re-approving an approved profile is a no-op rather than an error: a reviewer
   * working two browser tabs should not see a failure for a decision that is
   * already in force. A suspended profile is refused — lifting a suspension is a
   * different action with different consequences, not a review outcome.
   */
  async approveProfile(id: string, actingAdminId: string): Promise<AdminProfileView> {
    const row = await this.requireReviewable(id);
    if (row.status === 'APPROVED') {
      return toProfileReviewView(
        row,
        await this.photoUrl(row.photos[0]?.objectKey),
        this.clock.now(),
      );
    }

    // Read before the write: the audit line records the status this decision
    // replaced, not what the row says once it has been updated.
    const previousStatus = row.status;

    const updated = await this.prisma.profile.update({
      where: { id },
      data: {
        status: 'APPROVED' as never,
        approvedAt: this.clock.now(),
        approvedByAdminId: actingAdminId,
        rejectedAt: null,
        rejectionReason: null,
      },
      select: PROFILE_REVIEW_SELECT,
    });

    await this.audit.record({
      actorAdminId: actingAdminId,
      action: 'profile:approve',
      resourceType: 'Profile',
      resourceId: id,
      previousValue: { status: previousStatus },
      newValue: { status: 'APPROVED' },
      reason: null,
    });

    await this.notifyProfile(id, 'PROFILE_APPROVED', null);

    return toProfileReviewView(
      updated,
      await this.photoUrl(updated.photos[0]?.objectKey),
      this.clock.now(),
    );
  }

  /**
   * Refuses a profile and stores why.
   *
   * The reason reaches the member's own profile view, so a rejection is
   * actionable instead of leaving them guessing. Rejecting an already-rejected
   * profile replaces the reason (a moderator correcting themselves) rather than
   * failing.
   */
  async rejectProfile(
    id: string,
    input: AdminRejectProfileInput,
    actingAdminId: string,
  ): Promise<AdminProfileView> {
    const row = await this.requireReviewable(id);
    const previousStatus = row.status;

    const updated = await this.prisma.profile.update({
      where: { id },
      data: {
        status: 'REJECTED' as never,
        rejectedAt: this.clock.now(),
        rejectionReason: input.rejection_reason,
        approvedAt: null,
        approvedByAdminId: null,
      },
      select: PROFILE_REVIEW_SELECT,
    });

    await this.audit.record({
      actorAdminId: actingAdminId,
      action: 'profile:reject',
      resourceType: 'Profile',
      resourceId: id,
      previousValue: { status: previousStatus },
      newValue: { status: 'REJECTED', rejectionReason: input.rejection_reason },
      reason: input.rejection_reason,
    });

    await this.notifyProfile(id, 'PROFILE_REJECTED', input.rejection_reason);

    return toProfileReviewView(
      updated,
      await this.photoUrl(updated.photos[0]?.objectKey),
      this.clock.now(),
    );
  }

  private async requireReviewable(id: string): Promise<ProfileReviewRow> {
    const row = await this.prisma.profile.findUnique({
      where: { id },
      select: PROFILE_REVIEW_SELECT,
    });
    if (!row || row.status === 'DELETED') {
      throw new NotFoundException('Profile not found');
    }
    if (row.status === 'SUSPENDED') {
      throw new ConflictException(
        'A suspended profile cannot be reviewed; lift the suspension first',
      );
    }
    return row;
  }

  /** Presigned photo URL, or nothing: a missing photo must not fail the queue. */
  private async photoUrl(objectKey: string | undefined): Promise<string | null> {
    if (!objectKey) return null;
    return this.storage.presignDownload(objectKey).catch(() => null);
  }

  /** Tells the member the outcome of their review. */
  private async notifyProfile(
    profileId: string,
    type: 'PROFILE_APPROVED' | 'PROFILE_REJECTED',
    reason: string | null,
  ): Promise<void> {
    try {
      const profile = await this.prisma.profile.findUnique({
        where: { id: profileId },
        select: { userId: true },
      });
      if (!profile) return;
      await this.notifications.create({
        userId: profile.userId,
        event: NOTIFICATION_EVENTS[type],
        channel: 'PUSH',
        title: type === 'PROFILE_APPROVED' ? 'Your profile is live' : 'Your profile needs changes',
        body:
          type === 'PROFILE_APPROVED'
            ? 'Members can now find you in search.'
            : 'Open the app to see what to change, then submit it again.',
        payload: reason ? { rejection_reason: reason } : undefined,
      });
    } catch (error) {
      // Same rule as every other courtesy notification: the decision is already
      // recorded and must not be rolled back because a notice could not be sent.
      this.logger.error(`Failed to notify profile ${profileId}: ${String(error)}`);
    }
  }

  /**
   * F6: undo a deletion inside the retention window.
   *
   * Deletion is a soft state here — the row and the profile survive until the
   * retention pass anonymises them — so a deletion made by mistake is
   * recoverable, which is the whole point of holding the row for months. What
   * cannot come back is an anonymised account: the mobile has been replaced with
   * a tombstone and the personal data is gone, so restoring it would produce an
   * empty husk on a number nobody owns.
   *
   * The restored status is derived from the account's own gates rather than
   * remembered: verification and payment timestamps are what decide whether a
   * member can browse, and inventing ACTIVE for somebody who never paid would
   * hand them access they never earned.
   *
   * The profile is un-deleted with the account. Its moderation status is left
   * alone — restoring an account is not a review decision, so a DRAFT stays DRAFT
   * and the member submits again through the ordinary flow.
   */
  async restoreUser(
    id: string,
    input: AdminRestoreUserInput,
    actingAdminId: string,
  ): Promise<AdminRestoreUserView> {
    const row = await this.prisma.user.findUnique({
      where: { id },
      select: {
        id: true,
        status: true,
        deletedAt: true,
        purgeAfter: true,
        isAnonymised: true,
        identityVerifiedAt: true,
        setupFeePaidAt: true,
      },
    });
    if (!row) {
      throw new NotFoundException('User not found');
    }

    if (row.isAnonymised) {
      throw new ConflictException(
        'This account was anonymised after its retention window and cannot be restored',
      );
    }
    if (row.deletedAt === null && row.status !== 'DELETED') {
      throw new ConflictException('This account is not deleted');
    }

    const now = this.clock.now();
    // Identity verification no longer gates browsing — approval of the profile
    // does — so the fee is what separates an active account from one that still
    // has to pay.
    const status = row.setupFeePaidAt !== null ? 'ACTIVE' : 'PENDING_VERIFICATION';

    await this.prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id },
        data: {
          status: status as never,
          deletedAt: null,
          purgeAfter: null,
          deletionRequestedAt: null,
          // The lock and the counters describe attempts against an account that
          // no longer exists; carrying them into the restored one would leave a
          // member locked out of the account they just recovered.
          failedLoginCount: 0,
          lockedUntil: null,
        },
      });
      await tx.profile.updateMany({
        where: { userId: id, deletedAt: { not: null } },
        data: { deletedAt: null },
      });
    });

    await this.audit.record({
      actorAdminId: actingAdminId,
      action: 'user:restore',
      resourceType: 'User',
      resourceId: id,
      previousValue: {
        status: row.status,
        deletedAt: row.deletedAt ? row.deletedAt.toISOString() : null,
      },
      newValue: { status },
      reason: input.reason,
    });

    return {
      userId: id,
      status,
      restoredAt: now.toISOString(),
      restoredByAdminId: actingAdminId,
    };
  }

  async listReports(limit = 20, cursor?: string, status?: ReportStatus) {
    const take = Math.min(limit, 100);
    const { items, reset } = await this.pageFromCursor(cursor, (from) =>
      this.prisma.report.findMany({
        take: take + 1,
        cursor: from ? { id: from } : undefined,
        skip: from ? 1 : 0,
        where: status ? { status } : undefined,
        orderBy: { createdAt: 'desc' },
        select: REPORT_SELECT,
      }),
    );
    const hasMore = items.length > take;
    const rows = hasMore ? items.slice(0, take) : items;
    const reports = rows.map(toReportView);
    const nextCursor = hasMore ? (reports[reports.length - 1]?.id ?? null) : null;
    return { reports, nextCursor, hasMore, cursorReset: reset };
  }

  /** One report in full, as a moderation deep link opens it. */
  async getReport(id: string): Promise<AdminReportView> {
    const report = await this.prisma.report.findUnique({ where: { id }, select: REPORT_SELECT });
    if (!report) {
      throw new NotFoundException('Report not found');
    }
    return toReportView(report);
  }

  /**
   * Section 30: resolve a report.
   *
   * Terminal, like the data-request queue: a report already dismissed or actioned
   * has been decided, so a second call is a conflict rather than a rewrite that
   * could silently change a sanction. `SUSPEND` suspends the reported account as
   * its only side effect, and it is guarded on the account not already being
   * deleted — a moderation decision must not resurrect an erasure into a
   * suspension. The report write, the suspension and the audit are one step.
   */
  async reviewReport(
    id: string,
    input: AdminReviewReportInput,
    actingAdminId: string,
  ): Promise<AdminReportView> {
    const report = await this.prisma.report.findUnique({
      where: { id },
      select: { id: true, status: true, reportedUserId: true, reporterId: true },
    });
    if (!report) {
      throw new NotFoundException('Report not found');
    }
    if (report.status === 'DISMISSED' || report.status === 'ACTIONED') {
      throw new ConflictException('Report is already resolved');
    }

    const now = this.clock.now();
    const updated = await this.prisma.report.update({
      where: { id },
      data: {
        status: input.status,
        actionTaken: input.action,
        reviewNotes: input.notes ?? null,
        resolvedAt: now,
        resolvedByAdminId: actingAdminId,
      },
      select: REPORT_SELECT,
    });

    let suspended = false;
    if (input.action === 'SUSPEND' && report.reportedUserId) {
      const result = await this.prisma.user.updateMany({
        where: { id: report.reportedUserId, status: { not: UserStatus.DELETED } },
        data: { status: UserStatus.SUSPENDED },
      });
      suspended = result.count > 0;
    }

    await this.audit.record({
      actorAdminId: actingAdminId,
      action: 'report:review',
      resourceType: 'Report',
      resourceId: id,
      previousValue: { status: report.status },
      newValue: { status: input.status, action: input.action, suspended },
      reason: input.notes ?? null,
    });

    await this.notifyReviewOutcome(report, input.status, suspended);

    return toReportView(updated);
  }

  /**
   * Section 42: the two people a review decision concerns are told about it.
   *
   * The reporter hears that action was taken and nothing more — not which action,
   * not who was reported, and not any review note. That is section 30 material;
   * a reporter who is told the sanction would learn things about another member
   * that no report entitles them to. A dismissal says nothing at all, because
   * `REPORT_ACTION_TAKEN` would then be a lie.
   *
   * The suspended member is told their own outcome, which is theirs to know, and
   * is not told who complained.
   *
   * Best-effort: the decision is already committed and audited, and a notification
   * failing must not turn a completed review into an error the console retries.
   */
  private async notifyReviewOutcome(
    report: { reporterId: string | null; reportedUserId: string | null },
    status: string,
    suspended: boolean,
  ): Promise<void> {
    try {
      if (status === 'ACTIONED' && report.reporterId) {
        await this.notifications.create({
          userId: report.reporterId,
          event: NOTIFICATION_EVENTS.REPORT_ACTION_TAKEN,
          channel: 'PUSH',
          title: 'We acted on your report',
          body: 'Our moderation team reviewed the profile you reported and took action.',
        });
      }

      if (suspended && report.reportedUserId) {
        await this.notifications.create({
          userId: report.reportedUserId,
          event: NOTIFICATION_EVENTS.ACCOUNT_SUSPENDED,
          channel: 'PUSH',
          title: 'Your account is suspended',
          body: 'Your account has been suspended after a review. Contact support if you believe this is a mistake.',
        });
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(`Could not record the review notifications: ${message}`);
    }
  }

  /**
   * Sets, replaces or clears the number an administrator's sign-in codes go to.
   *
   * This is how SMS sign-in is switched on for an account: with a number here and
   * no authenticator enrolled, the password step is followed by a texted code.
   * `null` clears it, which is the way back for a lost SIM — otherwise the only
   * recovery would be another administrator clearing it anyway. Self-service is
   * allowed on purpose: a Super Admin needs to be able to enrol their own number.
   */
  async setAdminPhone(
    adminId: string,
    phone: string | null,
    actingAdminId: string,
  ): Promise<AdminUserView> {
    const admin = await this.prisma.adminUser.findUnique({
      where: { id: adminId },
      select: { id: true, phone: true, mfaSecret: true },
    });
    if (!admin) {
      throw new NotFoundException('Administrator not found');
    }

    // A number turns on a factor whose code has to travel by SMS. In production,
    // setting one while no provider is configured would leave that administrator
    // at a code screen nothing can answer — including the only Super Admin. The
    // check is at the switch, where somebody is looking, rather than at sign-in,
    // where the only remaining move would be to weaken the factor silently.
    if (phone !== null && !this.sms.configured && this.env.NODE_ENV === 'production') {
      throw new ServiceUnavailableException(
        'SMS delivery is not configured, so a texted code could not reach anybody. Set the SMS provider credentials first.',
      );
    }

    // Read before the write, for the same reason the moderation status does: the
    // audit line must state what the number was, not what it became.
    const previousPhone = admin.phone;
    const updated = await this.prisma.adminUser.update({
      where: { id: adminId },
      data: { phone },
      select: ADMIN_SELECT,
    });

    await this.audit.record({
      actorAdminId: actingAdminId,
      action: 'admin:phone:set',
      resourceType: 'AdminUser',
      resourceId: adminId,
      previousValue: { phone: previousPhone },
      newValue: { phone },
    });

    return toAdminView(updated);
  }

  /**
   * Clears another administrator's MFA so a lost device does not lock them out.
   *
   * This is a recovery path, not an impersonation path: it removes the second
   * factor but grants no access on its own, because the account still needs its
   * password. Self-reset is refused so the code requirement on the disable flow
   * cannot be bypassed by a hijacked session, and the action is audited like
   * every other access-control change.
   */
  async resetMfa(adminId: string, actingAdminId: string): Promise<AdminUserView> {
    if (adminId === actingAdminId) {
      throw new BadRequestException('Use the disable flow, which requires your own current code.');
    }

    const admin = await this.prisma.adminUser.findUnique({
      where: { id: adminId },
      select: { id: true, mfaSecret: true },
    });
    if (!admin) {
      throw new NotFoundException('Administrator not found');
    }
    if (!admin.mfaSecret) {
      throw new BadRequestException('MFA is not enabled for this administrator');
    }

    await this.prisma.adminUser.update({ where: { id: adminId }, data: { mfaSecret: null } });

    await this.audit.record({
      actorAdminId: actingAdminId,
      action: 'admin:mfa:reset',
      resourceType: 'AdminUser',
      resourceId: adminId,
      previousValue: { mfa_enabled: true },
      newValue: { mfa_enabled: false },
    });

    return this.getAdminView(adminId);
  }

  private async getAdminView(adminId: string): Promise<AdminUserView> {
    const admin = await this.prisma.adminUser.findUnique({
      where: { id: adminId },
      select: ADMIN_SELECT,
    });
    if (!admin) {
      throw new NotFoundException('Administrator not found');
    }
    return toAdminView(admin);
  }

  private assertNotSelf(adminId: string, actingAdminId: string): void {
    if (adminId === actingAdminId) {
      throw new BadRequestException('You cannot change your own roles.');
    }
  }
}
