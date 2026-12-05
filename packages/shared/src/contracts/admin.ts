/**
 * Admin & RBAC contracts — spec sections 24–33.
 *
 * THE PERMISSION CATALOGUE IS THE CONTRACT
 * ----------------------------------------
 * Section 33 requires that backend checks be permission-based, not role-based,
 * so a guard asks "does this admin hold `user:change_category`?" and never
 * "is this admin an ADMIN?". The catalogue below is the single list of keys that
 * can be granted; the API seeds the `Permission` table from it and guards are
 * annotated with keys from it. A key that is not here cannot be required, which
 * is what stops a typo in a decorator from silently granting access.
 *
 * IS_SENSITIVE mirrors `Permission.isSensitive` in the schema. Section 28 calls
 * out manual unlock grants specifically: a sensitive grant is one that must also
 * write an `AuditLog`/`AdminGrantAudit` row, which is why the flag lives beside
 * the key rather than only in the database.
 */

import { z } from 'zod';
import { IndianMobileSchema } from './auth.js';
import type { IdentityVerificationProvider, IdentityVerificationVendor } from './verification.js';
import {
  ADMIN_ROLE_SLUGS,
  DATA_REQUEST_STATUSES,
  GENDERS,
  MARITAL_STATUSES,
  PHOTO_STATUSES,
  PHOTO_TYPES,
  PROFILE_STATUSES,
  PROFILE_VISIBILITIES,
  REPORT_ACTION_TYPES,
  REPORT_STATUSES,
  type AdminRoleSlug,
  type DataRequestStatus,
  type DataRequestType,
  type ReportActionType,
  type ReportStatus,
} from '../enums.js';
import {
  DRINKING_HABITS,
  EATING_HABITS,
  EMPLOYED_IN,
  FAMILY_STATUSES,
  FAMILY_TYPES,
  FAMILY_VALUES,
  KUJA_DOSHAM_VALUES,
  PHYSICAL_STATUSES,
  ProfileDetailListSchema,
  SMOKING_HABITS,
} from './profile-details.js';
import { MasterListKeySchema } from './master-data.js';

export interface AdminPermissionDescriptor {
  /** The noun being acted on, e.g. `user`, `pricing`. */
  readonly resource: string;
  /** The verb, e.g. `read`, `write`, `grant`. */
  readonly action: string;
  /** True when the action must always be audited (section 28/32). */
  readonly sensitive: boolean;
  readonly description: string;
}

/**
 * Every permission the backend is allowed to check.
 *
 * Kept as a frozen object rather than an array so `keyof typeof` yields the
 * exact union of valid keys, and so a duplicate key is a compile error rather
 * than a silently collapsed array entry. `apps/api/prisma/seed.ts` seeds the
 * `Permission` table from this catalogue, so a key added to a guard but not here
 * cannot be granted, and a key here is always grantable.
 */
export const ADMIN_PERMISSIONS = {
  'user:read': {
    resource: 'user',
    action: 'read',
    sensitive: false,
    description: 'View user accounts',
  },
  'user:suspend': {
    resource: 'user',
    action: 'suspend',
    sensitive: true,
    description: 'Suspend an account',
  },
  'user:delete': {
    resource: 'user',
    action: 'delete',
    sensitive: true,
    description: 'Delete an account',
  },
  'user:change_category': {
    resource: 'user',
    action: 'change_category',
    sensitive: true,
    description: 'Move a user between net-worth categories (F2(a): Super Admin only)',
  },
  'user:restore': {
    resource: 'user',
    action: 'restore',
    sensitive: true,
    description: 'Bring a closed account back during its retention window (F6)',
  },
  'profile:read': {
    resource: 'profile',
    action: 'read',
    sensitive: false,
    description: 'View profiles',
  },
  'profile:approve': {
    resource: 'profile',
    action: 'approve',
    sensitive: false,
    description: 'Approve a profile',
  },
  'profile:reject': {
    resource: 'profile',
    action: 'reject',
    sensitive: false,
    description: 'Reject a profile',
  },
  'profile:suspend': {
    resource: 'profile',
    action: 'suspend',
    sensitive: true,
    description: 'Suspend a profile',
  },
  'profile:update': {
    resource: 'profile',
    action: 'update',
    sensitive: true,
    description: "Correct a member profile's details (always audited)",
  },
  'photo:review': {
    resource: 'photo',
    action: 'review',
    sensitive: false,
    description: 'Approve or reject a photo',
  },
  'payment:read': {
    resource: 'payment',
    action: 'read',
    sensitive: false,
    description: 'View payments',
  },
  'payment:refund': {
    resource: 'payment',
    action: 'refund',
    sensitive: true,
    description: 'Refund a payment',
  },
  'unlock:read': {
    resource: 'unlock',
    action: 'read',
    sensitive: false,
    description: 'View contact unlocks',
  },
  'unlock:grant': {
    resource: 'unlock',
    action: 'grant',
    sensitive: true,
    description: 'Grant an unlock without payment (F2(a): Super Admin only, always audited)',
  },
  'report:review': {
    resource: 'report',
    action: 'review',
    sensitive: false,
    description: 'Review and resolve a report',
  },
  'pricing:read': {
    resource: 'pricing',
    action: 'read',
    sensitive: false,
    description: 'View pricing versions',
  },
  'pricing:write': {
    resource: 'pricing',
    action: 'write',
    sensitive: true,
    description: 'Publish a pricing version (F2(a): Super Admin only)',
  },
  'notification:send': {
    resource: 'notification',
    action: 'send',
    sensitive: false,
    description: 'Compose and send an announcement',
  },
  'audit:read': {
    resource: 'audit',
    action: 'read',
    sensitive: false,
    description: 'Read the audit log',
  },
  'data_request:handle': {
    resource: 'data_request',
    action: 'handle',
    sensitive: true,
    description: 'Fulfil a data export/erasure request',
  },
  'identity_verify:read': {
    resource: 'identity_verify',
    action: 'read',
    sensitive: false,
    description: "View members' identity-verification state and failure reasons",
  },
  'identity_verify:review': {
    resource: 'identity_verify',
    action: 'review',
    sensitive: true,
    description: 'Approve or reject an identity verification',
  },
  'master_data:read': {
    resource: 'master_data',
    action: 'read',
    sensitive: false,
    description:
      'View the master lists members pick from (education, occupation, religion, sub-caste, state)',
  },
  'master_data:write': {
    resource: 'master_data',
    action: 'write',
    sensitive: true,
    description: 'Add, rename or retire a master-list value',
  },
  'system:read': {
    resource: 'system',
    action: 'read',
    sensitive: false,
    description:
      'View which integrations and feature flags this deployment is configured for (System status)',
  },
  'admin:manage': {
    resource: 'admin',
    action: 'manage',
    sensitive: true,
    description: 'Grant or revoke admin roles',
  },
} as const satisfies Record<string, AdminPermissionDescriptor>;

/** Every valid permission key. A guard can require nothing outside this union. */
export type AdminPermissionKey = keyof typeof ADMIN_PERMISSIONS;

export const AdminPermissionKeySchema = z.enum(
  Object.keys(ADMIN_PERMISSIONS) as [AdminPermissionKey, ...AdminPermissionKey[]],
);

export const AdminRoleSlugSchema = z.enum(ADMIN_ROLE_SLUGS);

/** The resolved `Permission` rows the seed should create. */
export function permissionCatalogueRows(): Array<{
  key: AdminPermissionKey;
  resource: string;
  action: string;
  description: string;
  isSensitive: boolean;
}> {
  return (Object.keys(ADMIN_PERMISSIONS) as AdminPermissionKey[]).map((key) => {
    const value = ADMIN_PERMISSIONS[key];
    return {
      key,
      resource: value.resource,
      action: value.action,
      description: value.description,
      isSensitive: value.sensitive,
    };
  });
}

// ---------------------------------------------------------------------------
// Auth
// ---------------------------------------------------------------------------

/**
 * Admins authenticate with email and password, unlike members (section 6).
 *
 * The minimum password length is enforced here so the API and any admin client
 * reject the same short secret; the record itself stores only a hash.
 */
export const AdminLoginSchema = z
  .object({
    email: z.string().trim().toLowerCase().email(),
    password: z.string().min(8).max(200),
  })
  .strict();
export type AdminLoginInput = z.infer<typeof AdminLoginSchema>;

export const AdminTokenPairSchema = z
  .object({
    access_token: z.string().min(1),
    refresh_token: z.string().min(1),
    token_type: z.literal('Bearer'),
    expires_in: z.number().int().positive(),
  })
  .strict();
export type AdminTokenPair = z.infer<typeof AdminTokenPairSchema>;

export const AdminRefreshSchema = z.object({ refresh_token: z.string().min(1) }).strict();
export type AdminRefreshInput = z.infer<typeof AdminRefreshSchema>;

// ---------------------------------------------------------------------------
// MFA (TOTP)
// ---------------------------------------------------------------------------

/**
 * A six-digit TOTP code. The regex is the whole check: length and alphabet, no
 * arithmetic, because a wrong-but-well-formed code is a normal rejection rather
 * than a validation error.
 */
export const AdminMfaCodeSchema = z.string().regex(/^\d{6}$/, 'must be a six-digit code');
export type AdminMfaCode = z.infer<typeof AdminMfaCodeSchema>;

/**
 * The result of a password check when the administrator has MFA enabled.
 *
 * When MFA is off, login answers with a plain `AdminTokenPair` as before; when it
 * is on, it answers with this instead. `mfa_required: true` is the discriminator,
 * so a client written against the old shape sees an object it does not recognise
 * rather than a token pair it would wrongly treat as a session.
 */
export const AdminMfaChallengeSchema = z
  .object({
    mfa_required: z.literal(true),
    /**
     * Which second factor is waiting. `totp` is the authenticator app; `sms` is a
     * code texted to the number on the administrator's record, used when no
     * authenticator is enrolled. The console needs this to ask for the right code
     * in the right words.
     */
    method: z.enum(['totp', 'sms']).default('totp'),
    challenge_token: z.string().min(1),
    expires_in: z.number().int().positive(),
    /** Masked destination, e.g. `••••••3210`; null for the authenticator factor. */
    phone_hint: z.string().nullable().default(null),
  })
  .strict();
export type AdminMfaChallenge = z.infer<typeof AdminMfaChallengeSchema>;

/** Login returns either a session or a challenge, never both. */
export const AdminLoginResponseSchema = z.union([AdminTokenPairSchema, AdminMfaChallengeSchema]);
export type AdminLoginResponse = z.infer<typeof AdminLoginResponseSchema>;

/** Completes an MFA login: the challenge from `/login` plus a current code. */
export const AdminMfaVerifySchema = z
  .object({ challenge_token: z.string().min(1), code: AdminMfaCodeSchema })
  .strict();
export type AdminMfaVerifyInput = z.infer<typeof AdminMfaVerifySchema>;

/**
 * Enrollment step one. The server returns the secret in both raw and `otpauth://`
 * form; the confirming code travels in the `activate` call, and the secret is
 * only persisted once that code proves the authenticator was set up.
 */
export const AdminMfaSetupViewSchema = z
  .object({
    secret: z.string().min(1),
    otpauth_uri: z.string().min(1),
    enrollment_token: z.string().min(1),
    expires_in: z.number().int().positive(),
  })
  .strict();
export type AdminMfaSetupView = z.infer<typeof AdminMfaSetupViewSchema>;

/** Enrollment step two: proves the authenticator holds the secret. */
export const AdminMfaActivateSchema = z
  .object({ enrollment_token: z.string().min(1), code: AdminMfaCodeSchema })
  .strict();
export type AdminMfaActivateInput = z.infer<typeof AdminMfaActivateSchema>;

export const AdminMfaActivateViewSchema = z.object({ mfa_enabled: z.literal(true) }).strict();
export type AdminMfaActivateView = z.infer<typeof AdminMfaActivateViewSchema>;

/** Turning MFA off requires a current code, so a stolen session is not enough. */
export const AdminMfaDisableSchema = z.object({ code: AdminMfaCodeSchema }).strict();
export type AdminMfaDisableInput = z.infer<typeof AdminMfaDisableSchema>;

export const AdminMfaDisableViewSchema = z.object({ mfa_enabled: z.literal(false) }).strict();
export type AdminMfaDisableView = z.infer<typeof AdminMfaDisableViewSchema>;

/**
 * Admin access-token claims.
 *
 * `typ` is `admin_access`, not `access`, so the member guard (which accepts only
 * `access`) can never accept an admin token and vice-versa. `roles` is carried so
 * the permissions guard knows which grants to resolve; it is deliberately roles
 * and not permissions, because a permission added to a role after the token was
 * issued must take effect without waiting for the token to expire.
 */
export interface AdminAccessTokenClaims {
  sub: string;
  typ: 'admin_access';
  roles: string[];
  iat: number;
  exp: number;
}

/** The authenticated administrator as an admin handler sees it. */
export interface AdminPrincipal {
  id: string;
  roles: string[];
}

export const AdminPrincipalSchema = z
  .object({
    id: z.string().min(1),
    roles: z.array(AdminRoleSlugSchema),
  })
  .strict();
export type AdminPrincipalShape = z.infer<typeof AdminPrincipalSchema>;

/**
 * The signed-in administrator as the console reads them (`GET /admin/me`).
 *
 * `roles` come from the token, `permissions` from the database at request time —
 * the same resolution the guard performs. The console needs the resolved set
 * because it draws its sidebar from it, and a link the API would refuse is a
 * promise the console cannot keep.
 */
export const AdminSessionViewSchema = z
  .object({
    id: z.string().min(1),
    email: z.string().email(),
    name: z.string().min(1),
    roles: z.array(AdminRoleSlugSchema),
    permissions: z.array(AdminPermissionKeySchema),
  })
  .strict();
export type AdminSessionView = z.infer<typeof AdminSessionViewSchema>;

// ---------------------------------------------------------------------------
// Admin list queries
// ---------------------------------------------------------------------------

/**
 * One member account, as an administrator opens it.
 *
 * It answers the question support is actually asked - "why can this member not
 * browse, or not be found" - so it carries the three gates (phone, identity,
 * setup fee), the net-worth band and the profile's moderation state.
 *
 * It deliberately carries no profile content: no name, no photograph, no
 * contact details, no birth date. Those are a separately permission-checked read
 * (section 13), and this view must not become a way around it. `profile` is the
 * administration metadata only, which is why it can say APPROVED without
 * showing what was approved.
 */
export interface AdminUserDetailView {
  id: string;
  email: string | null;
  mobile: string;
  status: AdminUserStatus;
  createdAt: string;
  lastLoginAt: string | null;
  isPhoneVerified: boolean;
  identityVerifiedAt: string | null;
  setupFeePaidAt: string | null;
  networthCategory: string;
  categoryReviewNote: string | null;
  categoryChangedAt: string | null;
  deletedAt: string | null;
  /** True once the retention pass has overwritten the personal data (section 21). */
  isAnonymised: boolean;
  profile: { id: string; status: string; visibility: string } | null;
}

/**
 * The account lifecycle states the member list can filter on.
 *
 * Declared here rather than reused from the auth contract because this is a
 * query surface: making a new state searchable should be a deliberate edit, not
 * something a schema change elsewhere switches on by accident.
 */
export const ADMIN_USER_STATUSES = [
  'PENDING_CATEGORY',
  'PENDING_VERIFICATION',
  'AWAITING_SETUP_FEE',
  'ACTIVE',
  'SUSPENDED',
  'DELETED',
] as const;
export type AdminUserStatus = (typeof ADMIN_USER_STATUSES)[number];

/**
 * Paging, filtering and search for the admin user list.
 *
 * `limit` is coerced because query parameters arrive as strings, and capped at
 * 100 so a single request cannot ask the database to scan the whole user table.
 * Not `.strict()`: a query string may legitimately carry extra tracking
 * parameters, and rejecting those would break a working client.
 *
 * `q` is the term support types while a member is on the phone: a mobile number
 * or part of an email address. Two characters is the floor because a single one
 * matches nearly every account and scans the whole table to say so, which is
 * both useless and expensive. It is trimmed, so a stray space is not a search.
 */
export const AdminListUsersQuerySchema = z.object({
  limit: z.coerce.number().int().positive().max(100).optional().default(20),
  cursor: z.string().min(1).optional(),
  status: z.enum(ADMIN_USER_STATUSES).optional(),
  q: z.string().trim().min(2).max(120).optional(),
});
export type AdminListUsersQuery = z.infer<typeof AdminListUsersQuerySchema>;

// ---------------------------------------------------------------------------
// Identity verification (the D9 read surface, section 24)
// ---------------------------------------------------------------------------

/**
 * The four states a stored row can hold.
 *
 * `NOT_STARTED` is deliberately absent. It is the answer the member-facing status
 * endpoint gives for an account with no verification row at all, so it is not a
 * value this list can filter on — asking for it could only ever return nothing.
 */
export const ADMIN_VERIFICATION_STATUSES = ['PENDING', 'VERIFIED', 'FAILED', 'EXPIRED'] as const;
export type AdminVerificationStatus = (typeof ADMIN_VERIFICATION_STATUSES)[number];

export const AdminListVerificationsQuerySchema = z.object({
  limit: z.coerce.number().int().positive().max(100).optional().default(20),
  cursor: z.string().min(1).optional(),
  status: z.enum(ADMIN_VERIFICATION_STATUSES).optional(),
});
export type AdminListVerificationsQuery = z.infer<typeof AdminListVerificationsQuerySchema>;

/**
 * One member's identity check, as support needs to read it: whether it passed,
 * and if it did not, why.
 *
 * Deliberately absent: `nameOnId` (the name printed on the Aadhaar, which the
 * member-facing flow uses only to warn about a mismatch), `providerReference`
 * and `screeningResult`. None of them answers "is this person verified, and if
 * not, what happened", and the first two are supplier-side material that a
 * support screen has no reason to hold. `aadhaarLast4` is carried only because
 * it is already masked to four digits and is how a member identifies the check
 * they are calling about.
 */
export interface AdminVerificationView {
  id: string;
  userId: string;
  /** The member's mobile: the handle they quote when they call in. */
  memberMobile: string;
  /** The account's lifecycle status, so a KYC result is read in context. */
  memberStatus: string;
  provider: IdentityVerificationProvider;
  vendor: IdentityVerificationVendor | null;
  status: AdminVerificationStatus;
  aadhaarLast4: string | null;
  yearOfBirth: number | null;
  failureCode: string | null;
  failureReason: string | null;
  /**
   * When Aadhaar-processing consent was recorded. H3 requires it to precede the
   * supplier call, and this timestamp is how that ordering is checked after the
   * fact rather than assumed.
   */
  consentedAt: string | null;
  verifiedAt: string | null;
  /**
   * A short-lived signed link to a manually uploaded identity document, or null.
   *
   * Only a manual check has one: a DigiLocker check keeps no copy at all, which
   * is the point of using it. Minted at read time and never stored.
   */
  documentUrl: string | null;
  /** When a document was put forward for review; null for DigiLocker rows. */
  documentSubmittedAt: string | null;
  /** When an administrator decided a manual check; null until then. */
  reviewedAt: string | null;
  reviewNote: string | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * Approving or rejecting a manually uploaded identity document.
 *
 * `REJECT` must say why. The member sees the reason on their verification
 * screen, and "your document was refused" with no explanation leaves them
 * re-uploading the same file. `APPROVE` carries no note, and one sent anyway is
 * refused rather than stored, so a stale form cannot attach a complaint to a
 * check that passed.
 */
export const AdminReviewVerificationSchema = z
  .object({
    decision: z.enum(['APPROVE', 'REJECT']),
    note: z.string().trim().max(500).optional(),
  })
  .strict()
  .refine((value) => value.decision !== 'REJECT' || (value.note ?? '').length > 0, {
    message: 'A rejection requires a reason',
    path: ['note'],
  })
  .refine((value) => value.decision !== 'APPROVE' || value.note === undefined, {
    message: 'An approval carries no rejection reason',
    path: ['note'],
  });

export type AdminReviewVerificationInput = z.infer<typeof AdminReviewVerificationSchema>;

// ---------------------------------------------------------------------------
// Admin management (section 24: roles and administrators)
// ---------------------------------------------------------------------------

/**
 * Creating an administrator.
 *
 * The password floor is 12 here, above the 8 on login: a login only has to match
 * an existing secret, while a create is where a weak secret is first accepted,
 * and a weak admin credential is the single most valuable thing to guess. At
 * least one role is required — an administrator with no role can sign in and do
 * nothing, which is a support ticket rather than an account.
 */
export const AdminCreateSchema = z
  .object({
    email: z.string().trim().toLowerCase().email(),
    name: z.string().trim().min(1).max(120),
    password: z.string().min(12).max(200),
    roles: z.array(AdminRoleSlugSchema).min(1).max(ADMIN_ROLE_SLUGS.length),
    /**
     * Optional: with a number on file and no authenticator enrolled, this
     * administrator signs in with a password plus a texted code.
     */
    phone: IndianMobileSchema.optional(),
  })
  .strict()
  .refine((value) => new Set(value.roles).size === value.roles.length, {
    message: 'roles must not repeat',
    path: ['roles'],
  });
export type AdminCreateInput = z.infer<typeof AdminCreateSchema>;

/**
 * Sets, replaces or clears an administrator's sign-in number.
 *
 * `null` is allowed so the number can be removed: without a way back, an
 * administrator whose SIM is gone would be stuck behind a code nobody can read.
 */
export const AdminSetPhoneSchema = z.object({ phone: IndianMobileSchema.nullable() }).strict();
export type AdminSetPhoneInput = z.infer<typeof AdminSetPhoneSchema>;

export const AdminAssignRoleSchema = z.object({ role: AdminRoleSlugSchema }).strict();
export type AdminAssignRoleInput = z.infer<typeof AdminAssignRoleSchema>;

export const AdminListAdminsQuerySchema = z.object({
  limit: z.coerce.number().int().positive().max(100).optional().default(20),
  cursor: z.string().min(1).optional(),
});
export type AdminListAdminsQuery = z.infer<typeof AdminListAdminsQuerySchema>;

/** A role and the permissions it currently grants, as the role screen shows it. */
export interface AdminRoleView {
  id: string;
  slug: AdminRoleSlug;
  name: string;
  description: string | null;
  permissions: Array<{
    key: AdminPermissionKey;
    resource: string;
    action: string;
    sensitive: boolean;
  }>;
}

/** An administrator as the admin-management list shows them. Never carries a hash. */
export interface AdminUserView {
  id: string;
  email: string;
  name: string;
  status: string;
  roles: AdminRoleSlug[];
  /** True once TOTP enrollment is confirmed; the secret itself never leaves the server. */
  mfaEnabled: boolean;
  /**
   * The number an SMS sign-in code is sent to, or null. Kept masked in views is
   * not possible — the administrator (and the Super Admin managing them) has to
   * see which number is on file.
   */
  phone: string | null;
  lastLoginAt: string | null;
  createdAt: string;
}

// ---------------------------------------------------------------------------
// Audited enrichment actions (F2(a): category, pricing and manual unlock)
// ---------------------------------------------------------------------------

/**
 * A rupee amount with at most two decimals, as a string.
 *
 * Matches the money literal used elsewhere (`UnlockPriceSchema`), and is a
 * string rather than a number so a value like `0.1` never enters the API as a
 * binary float that could round differently on the way to storage.
 */
const RupeesSchema = z.string().regex(/^\d+(\.\d{1,2})?$/);

/**
 * Section 25: move a user between net-worth categories.
 *
 * Both fields are required. The category is *not* the numeric net worth — it is
 * a key into `net_worth_category_ref`, validated server-side, so a client cannot
 * invent a band. `reason` is mandatory because a category change is an
 * access-control decision (section 3): without a reason the audit row cannot
 * explain why a user's visibility scope changed.
 */
export const AdminChangeCategorySchema = z
  .object({
    category: z.string().trim().min(1).max(64),
    reason: z.string().trim().min(1).max(500),
  })
  .strict();
export type AdminChangeCategoryInput = z.infer<typeof AdminChangeCategorySchema>;

export interface AdminCategoryChangeView {
  userId: string;
  previousCategory: string;
  networthCategory: string;
  changedAt: string;
  changedByAdminId: string;
}

/**
 * F6: undo a deletion while the row is still inside its retention window.
 *
 * The reason is mandatory for the same purpose as a category change: bringing an
 * account back is an access-control decision, and the audit row has to explain
 * it afterwards. Restoration is refused once the account has been anonymised,
 * because by then the personal data the account existed for is gone.
 */
export const AdminRestoreUserSchema = z
  .object({
    reason: z.string().trim().min(1).max(500),
  })
  .strict();
export type AdminRestoreUserInput = z.infer<typeof AdminRestoreUserSchema>;

export interface AdminRestoreUserView {
  userId: string;
  status: string;
  restoredAt: string;
  restoredByAdminId: string;
}

/**
 * Section 29: publish a new pricing version.
 *
 * `gstPercent` is a percentage (18 = 18%), converted to the stored fraction
 * server-side, because an administrator thinks in percent while the column is a
 * `Decimal(5,4)` rate. Publishing is append-only: the service closes the current
 * row and opens the next version, so historical payments keep their amount.
 */
export const AdminPublishPricingSchema = z
  .object({
    category: z.string().trim().min(1).max(64),
    baseAmount: RupeesSchema,
    gstPercent: z.number().min(0).max(100),
    note: z.string().trim().max(280).optional(),
  })
  .strict();
export type AdminPublishPricingInput = z.infer<typeof AdminPublishPricingSchema>;

export interface AdminPricingView {
  id: string;
  category: string;
  baseAmount: string;
  gstRate: string;
  version: number;
  effectiveFrom: string;
  effectiveTo: string | null;
  note: string | null;
  createdByAdminId: string | null;
  createdAt: string;
}

/**
 * Section 28: grant a contact unlock without a payment.
 *
 * One field names the profile; the owner is resolved server-side, so a caller
 * cannot grant an unlock against a user id that does not own the profile. The
 * reason is mandatory: this is the one path that discloses contact information
 * with no money behind it, and the audit is the only thing that can explain it.
 */
export const AdminGrantUnlockSchema = z
  .object({
    profileId: z.string().trim().min(1),
    reason: z.string().trim().min(1).max(500),
  })
  .strict();
export type AdminGrantUnlockInput = z.infer<typeof AdminGrantUnlockSchema>;

export interface AdminGrantUnlockView {
  profileId: string;
  targetUserId: string;
  grantedAt: string;
  expiresAt: string;
  reason: string;
}

// ---------------------------------------------------------------------------
// Data-subject requests (sections 21, 32)
// ---------------------------------------------------------------------------

export const AdminListDataRequestsQuerySchema = z.object({
  status: z.enum(DATA_REQUEST_STATUSES).optional(),
  limit: z.coerce.number().int().positive().max(100).optional().default(20),
  cursor: z.string().min(1).optional(),
});
export type AdminListDataRequestsQuery = z.infer<typeof AdminListDataRequestsQuerySchema>;

/**
 * Resolving a data request.
 *
 * Only `COMPLETED` and `REJECTED` are terminal, so only those are accepted: a
 * request cannot be moved back to `REQUESTED` once an administrator has touched
 * it. A rejection must carry notes, because a refused erasure request is exactly
 * the decision a data subject is entitled to see explained.
 */
export const AdminResolveDataRequestSchema = z
  .object({
    status: z.enum(['COMPLETED', 'REJECTED']),
    resolutionNotes: z.string().trim().max(2000).optional(),
  })
  .strict()
  .refine((value) => value.status !== 'REJECTED' || (value.resolutionNotes ?? '').length > 0, {
    message: 'A rejection requires resolution notes',
    path: ['resolutionNotes'],
  });
export type AdminResolveDataRequestInput = z.infer<typeof AdminResolveDataRequestSchema>;

export interface AdminDataRequestView {
  id: string;
  userId: string;
  type: DataRequestType;
  status: DataRequestStatus;
  requestedAt: string;
  dueAt: string;
  completedAt: string | null;
  resolutionNotes: string | null;
  handledByAdminId: string | null;
}

// ---------------------------------------------------------------------------
// Report review queue (sections 20, 30)
// ---------------------------------------------------------------------------

/** Paging plus an optional lifecycle filter for the moderation queue. */
export const AdminListReportsQuerySchema = z.object({
  status: z.enum(REPORT_STATUSES).optional(),
  limit: z.coerce.number().int().positive().max(100).optional().default(20),
  cursor: z.string().min(1).optional(),
});
export type AdminListReportsQuery = z.infer<typeof AdminListReportsQuerySchema>;

/**
 * A report as the moderation queue shows it.
 *
 * It carries the reporter and reported **ids** and the free-text description,
 * because an administrator triaging the queue has to be able to decide without a
 * second request — that is the whole point of a queue. It carries no name or
 * photograph: those live on the profile and user endpoints, which are separately
 * permission-checked, so this view cannot leak a section-13 hidden field through
 * a side door.
 */
export interface AdminReportView {
  id: string;
  status: ReportStatus;
  reason_code: string;
  reporter_user_id: string;
  reported_profile_id: string | null;
  reported_user_id: string | null;
  description: string | null;
  review_notes: string | null;
  action_taken: ReportActionType | null;
  resolved_at: string | null;
  resolved_by_admin_id: string | null;
  created_at: string;
  updated_at: string;
}

/**
 * Resolving a report.
 *
 * Only the two terminal states are accepted: a resolution *is* a decision, so
 * "still open" is not something this call can set, exactly as the data-request
 * queue refuses a non-terminal status. `DISMISS` must pair with `DISMISSED` and
 * every other action with `ACTIONED`, so the recorded action and the lifecycle
 * status cannot disagree. Notes are required to action, because a sanction with
 * no recorded reason cannot be reviewed or appealed. `SUSPEND` additionally
 * suspends the reported account; the remaining actions are recorded on the
 * report for the audit trail without an automatic side effect yet.
 */
export const AdminReviewReportSchema = z
  .object({
    status: z.enum(['DISMISSED', 'ACTIONED']),
    action: z.enum(REPORT_ACTION_TYPES),
    notes: z.string().trim().max(2000).optional(),
  })
  .strict()
  .refine((value) => (value.action === 'DISMISS') === (value.status === 'DISMISSED'), {
    message: 'A dismissal is filed as DISMISSED; every other action as ACTIONED',
    path: ['status'],
  })
  .refine((value) => value.status !== 'ACTIONED' || (value.notes ?? '').length > 0, {
    message: 'An actioned report requires review notes',
    path: ['notes'],
  });
export type AdminReviewReportInput = z.infer<typeof AdminReviewReportSchema>;

// ---------------------------------------------------------------------------
// Photo review queue (section 9)
// ---------------------------------------------------------------------------

export const AdminListPhotosQuerySchema = z.object({
  status: z.enum(PHOTO_STATUSES).optional().default('PENDING_REVIEW'),
  limit: z.coerce.number().int().positive().max(100).optional().default(20),
  cursor: z.string().min(1).optional(),
});
export type AdminListPhotosQuery = z.infer<typeof AdminListPhotosQuerySchema>;

/**
 * A photo as the review queue shows it.
 *
 * `url` is a short-lived presigned GET, not an object key: an administrator
 * cannot decide about an image they cannot see, and handing the console the key
 * would either mean it builds its own signed URL (with credentials it must not
 * hold) or that the bucket is public. It expires, like every other image URL in
 * the product (section 41).
 *
 * The ids and the member's first name are enough to triage; the queue does not
 * repeat contact details, which live on the user endpoint behind `user:read`.
 */
export const AdminPhotoViewSchema = z
  .object({
    id: z.string().min(1),
    profile_id: z.string().min(1),
    profile_name: z.string().nullable(),
    /**
     * The account behind the photo, so the queue can open the profile in full
     * instead of only naming it. Nullable like `profile_name`: a photo whose
     * profile row has gone still has to be listed. It is the account id and not
     * a contact detail, which this queue still does not carry.
     */
    profile_user_id: z.string().min(1).nullable(),
    status: z.enum(PHOTO_STATUSES),
    photo_type: z.enum(PHOTO_TYPES),
    url: z.string().min(1),
    uploaded_at: z.string().datetime(),
    reviewed_at: z.string().datetime().nullable(),
    rejection_reason: z.string().nullable(),
    reviewed_by_admin_id: z.string().nullable(),
  })
  .strict();
export type AdminPhotoView = z.infer<typeof AdminPhotoViewSchema>;

export const AdminPhotoListResponseSchema = z
  .object({
    photos: z.array(AdminPhotoViewSchema),
    nextCursor: z.string().nullable(),
    hasMore: z.boolean(),
    /**
     * Whether the page this was asked for is gone, so the first page is being
     * served instead. A cursor carried in a URL outlives the row it names — an
     * approved photo leaves the pending queue — and a page that silently
     * relabels itself as the first one looks like the queue that was asked
     * for. This is what lets the console say the fallback happened.
     */
    cursorReset: z.boolean(),
  })
  .strict();
export type AdminPhotoListResponse = z.infer<typeof AdminPhotoListResponseSchema>;

/**
 * Approving or rejecting one photo.
 *
 * `REJECT` must say why: a rejection with no reason leaves the member looking at
 * a photo that simply vanished, and section 9's rejection path exists precisely
 * so they can be told. `APPROVE` carries no reason, and any sent one is refused
 * rather than stored, so a stale form cannot attach an explanation to an approval.
 */
export const AdminReviewPhotoSchema = z
  .object({
    decision: z.enum(['APPROVE', 'REJECT']),
    rejection_reason: z.string().trim().max(500).optional(),
  })
  .strict()
  .refine((value) => value.decision !== 'REJECT' || (value.rejection_reason ?? '').length > 0, {
    message: 'A rejection requires a reason',
    path: ['rejection_reason'],
  })
  .refine((value) => value.decision !== 'APPROVE' || value.rejection_reason === undefined, {
    message: 'An approval carries no rejection reason',
    path: ['rejection_reason'],
  });
export type AdminReviewPhotoInput = z.infer<typeof AdminReviewPhotoSchema>;

// ---------------------------------------------------------------------------
// Profile review queue (section 26)
// ---------------------------------------------------------------------------

export const AdminListProfilesQuerySchema = z.object({
  status: z
    .enum(['PENDING_REVIEW', 'APPROVED', 'REJECTED', 'SUSPENDED'])
    .optional()
    .default('PENDING_REVIEW'),
  /** Free text: matches the profile's name, its account's mobile, or its id. */
  q: z.string().trim().max(80).optional(),
  limit: z.coerce.number().int().positive().max(100).optional().default(20),
  cursor: z.string().min(1).optional(),
});
export type AdminListProfilesQuery = z.infer<typeof AdminListProfilesQuerySchema>;

/** Suspending a profile: the reason is kept, and the member is told. */
export const AdminSuspendProfileSchema = z
  .object({
    reason: z.string().trim().min(5, 'must explain the suspension').max(500),
  })
  .strict();
export type AdminSuspendProfileInput = z.infer<typeof AdminSuspendProfileSchema>;

/**
 * A profile as the review queue shows it.
 *
 * This is the one admin view that carries profile content — the name, city and a
 * photo URL — because approving a profile *is* a judgement about that content; the
 * queue would be pointless otherwise. It still stops short of contact details:
 * those belong to `user:read`, not to profile review.
 */
export const AdminProfileViewSchema = z
  .object({
    id: z.string().min(1),
    user_id: z.string().min(1),
    name: z.string(),
    city: z.string().nullable(),
    age: z.number().int().nullable(),
    status: z.enum(['DRAFT', 'PENDING_REVIEW', 'APPROVED', 'REJECTED', 'SUSPENDED', 'DELETED']),
    photo_url: z.string().nullable(),
    submitted_at: z.string().datetime(),
    reviewed_at: z.string().datetime().nullable(),
    rejection_reason: z.string().nullable(),
  })
  .strict();
export type AdminProfileView = z.infer<typeof AdminProfileViewSchema>;

export const AdminProfileListResponseSchema = z
  .object({
    profiles: z.array(AdminProfileViewSchema),
    nextCursor: z.string().nullable(),
    hasMore: z.boolean(),
    /** As on the photo queue: the page named is gone, so this is the first. */
    cursorReset: z.boolean(),
  })
  .strict();
export type AdminProfileListResponse = z.infer<typeof AdminProfileListResponseSchema>;

// ---------------------------------------------------------------------------
// One profile in depth (support correction)
// ---------------------------------------------------------------------------

const nullableText = (max: number) => z.string().max(max).nullable();

/**
 * One photo in the profile's read-only strip.
 *
 * `url` is a short-lived presigned GET, like the photo queue's, because the
 * console holds no storage credentials and the bucket is not public. The status
 * is shown so a photograph that is missing from discovery can be explained, not
 * so it can be decided here — approving or rejecting one is section 9's queue.
 */
export const AdminProfilePhotoSchema = z
  .object({
    id: z.string().min(1),
    url: z.string().min(1),
    status: z.enum(PHOTO_STATUSES),
    photo_type: z.enum(PHOTO_TYPES),
    is_primary: z.boolean(),
    uploaded_at: z.string().datetime(),
    rejection_reason: z.string().nullable(),
  })
  .strict();
export type AdminProfilePhoto = z.infer<typeof AdminProfilePhotoSchema>;

/**
 * A member profile as the console's own page shows it.
 *
 * Wider than the review queue on purpose: an administrator correcting a member's
 * details has to see what is actually stored. `profile:read` already gates
 * profile content, and the account's contact details stay on the user view —
 * this is the profile, not the account. `photos` is the profile's own strip,
 * read-only and signed at the moment of the read, so the in-depth view is not
 * missing the images a member is found by.
 */
export const AdminProfileDetailSchema = z
  .object({
    id: z.string().min(1),
    user_id: z.string().min(1),
    status: z.enum(PROFILE_STATUSES),
    visibility: z.enum(PROFILE_VISIBILITIES),
    photos: z.array(AdminProfilePhotoSchema),
    first_name: z.string(),
    last_name: z.string().nullable(),
    gender: z.enum(GENDERS),
    date_of_birth: z.string(),
    time_of_birth: z.string().nullable(),
    place_of_birth: z.string().nullable(),
    height_cm: z.number().int().nullable(),
    weight_kg: z.number().int().nullable(),
    marital_status: z.string().nullable(),
    physical_status: z.string().nullable(),
    religion: z.string().nullable(),
    sub_caste: z.string().nullable(),
    community: z.string().nullable(),
    mother_tongue: z.string().nullable(),
    languages_known: z.array(z.string()),
    swagotra: z.string().nullable(),
    maternal_gothra: z.string().nullable(),
    rashi: z.string().nullable(),
    nakshatra: z.string().nullable(),
    gan: z.string().nullable(),
    manglik_status: z.string().nullable(),
    education: z.string().nullable(),
    profession: z.string().nullable(),
    employed_in: z.string().nullable(),
    company: z.string().nullable(),
    annual_income: z.string().nullable(),
    work_location: z.string().nullable(),
    fathers_occupation: z.string().nullable(),
    mothers_occupation: z.string().nullable(),
    siblings: z.string().nullable(),
    family_location: z.string().nullable(),
    family_description: z.string().nullable(),
    family_value: z.string().nullable(),
    family_type: z.string().nullable(),
    family_status: z.string().nullable(),
    native_place: z.string().nullable(),
    brothers_count: z.number().int().nullable(),
    brothers_married_count: z.number().int().nullable(),
    sisters_count: z.number().int().nullable(),
    sisters_married_count: z.number().int().nullable(),
    food_preference: z.string().nullable(),
    smoking: z.string().nullable(),
    drinking: z.string().nullable(),
    about_me: z.string().nullable(),
    hobbies: z.array(z.string()),
    favourite_music: z.array(z.string()),
    sports: z.array(z.string()),
    favourite_food: z.array(z.string()),
    country: z.string().nullable(),
    state: z.string().nullable(),
    district: z.string().nullable(),
    city: z.string().nullable(),
    submitted_at: z.string().datetime(),
    approved_at: z.string().datetime().nullable(),
    rejected_at: z.string().datetime().nullable(),
    rejection_reason: z.string().nullable(),
    updated_at: z.string().datetime(),
  })
  .strict();
export type AdminProfileDetail = z.infer<typeof AdminProfileDetailSchema>;

/**
 * Correcting a profile from the console.
 *
 * Every field is optional: this is a correction, not a re-entry of the whole
 * profile, and an absent key means "leave it alone" exactly as the member's own
 * PATCH does. The master-list-backed columns (education, profession, community)
 * are intentionally absent — they are ids that have to be resolved against their
 * lists — and so are gender and photographs, which are not support corrections.
 *
 * The reason is mandatory because the write is audited (`profile:update` is a
 * sensitive permission): an edit that changes a member's visible data without a
 * recorded explanation is indistinguishable from a mistake.
 */
export const AdminProfileUpdateSchema = z
  .object({
    reason: z.string().trim().min(1).max(500),
    first_name: z.string().trim().min(1).max(80).optional(),
    last_name: nullableText(80).optional(),
    date_of_birth: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, 'must be an ISO date (YYYY-MM-DD)')
      .optional(),
    height_cm: z.number().int().min(90).max(250).nullable().optional(),
    weight_kg: z.number().int().min(25).max(300).nullable().optional(),
    marital_status: z.enum(MARITAL_STATUSES).nullable().optional(),
    physical_status: z.enum(PHYSICAL_STATUSES).nullable().optional(),
    religion: nullableText(80).optional(),
    sub_caste: nullableText(80).optional(),
    mother_tongue: nullableText(60).optional(),
    languages_known: ProfileDetailListSchema.optional(),
    swagotra: nullableText(60).optional(),
    maternal_gothra: nullableText(60).optional(),
    rashi: nullableText(40).optional(),
    nakshatra: nullableText(40).optional(),
    gan: nullableText(60).optional(),
    manglik_status: z.enum(KUJA_DOSHAM_VALUES).nullable().optional(),
    employed_in: z.enum(EMPLOYED_IN).nullable().optional(),
    company: nullableText(120).optional(),
    annual_income: nullableText(60).optional(),
    work_location: nullableText(120).optional(),
    fathers_occupation: nullableText(120).optional(),
    mothers_occupation: nullableText(120).optional(),
    siblings: nullableText(120).optional(),
    family_location: nullableText(120).optional(),
    family_description: nullableText(2000).optional(),
    family_value: z.enum(FAMILY_VALUES).nullable().optional(),
    family_type: z.enum(FAMILY_TYPES).nullable().optional(),
    family_status: z.enum(FAMILY_STATUSES).nullable().optional(),
    native_place: nullableText(120).optional(),
    brothers_count: z.number().int().min(0).max(20).nullable().optional(),
    brothers_married_count: z.number().int().min(0).max(20).nullable().optional(),
    sisters_count: z.number().int().min(0).max(20).nullable().optional(),
    sisters_married_count: z.number().int().min(0).max(20).nullable().optional(),
    food_preference: z.enum(EATING_HABITS).nullable().optional(),
    smoking: z.enum(SMOKING_HABITS).nullable().optional(),
    drinking: z.enum(DRINKING_HABITS).nullable().optional(),
    about_me: z
      .string()
      .trim()
      .min(50, 'must be at least 50 characters')
      .max(2000)
      .nullable()
      .optional(),
    hobbies: ProfileDetailListSchema.optional(),
    favourite_music: ProfileDetailListSchema.optional(),
    sports: ProfileDetailListSchema.optional(),
    favourite_food: ProfileDetailListSchema.optional(),
    country: z
      .string()
      .trim()
      .length(2)
      .transform((v) => v.toUpperCase())
      .nullable()
      .optional(),
    state: nullableText(80).optional(),
    district: nullableText(80).optional(),
    city: nullableText(80).optional(),
  })
  .strict();
export type AdminProfileUpdateInput = z.infer<typeof AdminProfileUpdateSchema>;

/**
 * Refusing a profile.
 *
 * Two routes rather than one with a decision field, because the permission
 * catalogue grants profile:approve and profile:reject separately: a single
 * endpoint would have to require both and would hand every reviewer powers they
 * were never granted.
 *
 * A reason is mandatory. The member has to know what to change, and this is the
 * only place it is stored.
 */
export const AdminRejectProfileSchema = z
  .object({
    rejection_reason: z.string().trim().min(1).max(500),
  })
  .strict();
export type AdminRejectProfileInput = z.infer<typeof AdminRejectProfileSchema>;

// ---------------------------------------------------------------------------
// Master lists (D3: admin-managed reference data)
// ---------------------------------------------------------------------------

/**
 * One value as the console shows it, retired ones included.
 *
 * `is_active` is part of the view because retiring is the only way a value is
 * ever removed: the row stays for the profiles that already point at it, and an
 * administrator has to be able to see it again to restore it.
 */
export const AdminMasterListValueViewSchema = z
  .object({
    id: z.string().min(1),
    value: z.string().min(1),
    group: z.string().nullable(),
    is_active: z.boolean(),
    sort_order: z.number().int(),
  })
  .strict();
export type AdminMasterListValueView = z.infer<typeof AdminMasterListValueViewSchema>;

export const AdminMasterListViewSchema = z
  .object({
    key: MasterListKeySchema,
    label: z.string().min(1),
    is_active: z.boolean(),
    values: z.array(AdminMasterListValueViewSchema),
  })
  .strict();
export type AdminMasterListView = z.infer<typeof AdminMasterListViewSchema>;

export const AdminMasterListsResponseSchema = z
  .object({ lists: z.array(AdminMasterListViewSchema) })
  .strict();
export type AdminMasterListsResponse = z.infer<typeof AdminMasterListsResponseSchema>;

/**
 * The length limit on a value or a section label.
 *
 * Generous compared with what the client's lists actually contain (the longest
 * occupation is well under half of it) but short enough that a pasted paragraph
 * is refused rather than rendered into a picker.
 */
export const MASTER_LIST_VALUE_MAX_LENGTH = 80;

const MasterListEntrySchema = z.string().trim().min(1).max(MASTER_LIST_VALUE_MAX_LENGTH);

/**
 * Adding a value.
 *
 * `group` is optional here and decided by the service against the list itself:
 * a list that has sections requires one, a flat list refuses one, and the
 * sub-caste list only accepts a religion. Encoding those rules in the schema
 * would mean duplicating the list data into the contract.
 */
export const AdminCreateMasterListValueSchema = z
  .object({
    value: MasterListEntrySchema,
    group: MasterListEntrySchema.optional(),
  })
  .strict();
export type AdminCreateMasterListValueInput = z.infer<typeof AdminCreateMasterListValueSchema>;

/**
 * Renaming a value, or retiring/restoring it.
 *
 * Renaming is what fixes a client spelling ("Orissa" to "Odisha"): profiles
 * reference the row by id, so the new label is what every member sees without a
 * data migration. A group is deliberately not editable — moving a sub-caste to
 * another religion is a different fact, not a correction.
 */
export const AdminUpdateMasterListValueSchema = z
  .object({
    value: MasterListEntrySchema.optional(),
    is_active: z.boolean().optional(),
  })
  .strict()
  .refine((input) => input.value !== undefined || input.is_active !== undefined, {
    message: 'Nothing to change',
  });
export type AdminUpdateMasterListValueInput = z.infer<typeof AdminUpdateMasterListValueSchema>;
