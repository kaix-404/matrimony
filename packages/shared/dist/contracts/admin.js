"use strict";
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
Object.defineProperty(exports, "__esModule", { value: true });
exports.MASTER_LIST_VALUE_MAX_LENGTH = exports.AdminMasterListsResponseSchema = exports.AdminMasterListViewSchema = exports.AdminMasterListValueViewSchema = exports.AdminRejectProfileSchema = exports.AdminProfileUpdateSchema = exports.AdminProfileDetailSchema = exports.AdminProfilePhotoSchema = exports.AdminProfileListResponseSchema = exports.AdminProfileViewSchema = exports.AdminSuspendProfileSchema = exports.AdminListProfilesQuerySchema = exports.AdminReviewPhotoSchema = exports.AdminPhotoListResponseSchema = exports.AdminPhotoViewSchema = exports.AdminListPhotosQuerySchema = exports.AdminReviewReportSchema = exports.AdminListReportsQuerySchema = exports.AdminResolveDataRequestSchema = exports.AdminListDataRequestsQuerySchema = exports.AdminGrantUnlockSchema = exports.AdminPublishPricingSchema = exports.AdminRestoreUserSchema = exports.AdminChangeCategorySchema = exports.AdminListAdminsQuerySchema = exports.AdminAssignRoleSchema = exports.AdminSetPhoneSchema = exports.AdminCreateSchema = exports.AdminReviewVerificationSchema = exports.AdminListVerificationsQuerySchema = exports.ADMIN_VERIFICATION_STATUSES = exports.AdminListUsersQuerySchema = exports.ADMIN_USER_STATUSES = exports.AdminSessionViewSchema = exports.AdminPrincipalSchema = exports.AdminMfaDisableViewSchema = exports.AdminMfaDisableSchema = exports.AdminMfaActivateViewSchema = exports.AdminMfaActivateSchema = exports.AdminMfaSetupViewSchema = exports.AdminMfaVerifySchema = exports.AdminLoginResponseSchema = exports.AdminMfaChallengeSchema = exports.AdminMfaCodeSchema = exports.AdminRefreshSchema = exports.AdminTokenPairSchema = exports.AdminLoginSchema = exports.AdminRoleSlugSchema = exports.AdminPermissionKeySchema = exports.ADMIN_PERMISSIONS = void 0;
exports.AdminUpdateMasterListValueSchema = exports.AdminCreateMasterListValueSchema = void 0;
exports.permissionCatalogueRows = permissionCatalogueRows;
const zod_1 = require("zod");
const auth_js_1 = require("./auth.js");
const enums_js_1 = require("../enums.js");
const profile_details_js_1 = require("./profile-details.js");
const master_data_js_1 = require("./master-data.js");
/**
 * Every permission the backend is allowed to check.
 *
 * Kept as a frozen object rather than an array so `keyof typeof` yields the
 * exact union of valid keys, and so a duplicate key is a compile error rather
 * than a silently collapsed array entry. `apps/api/prisma/seed.ts` seeds the
 * `Permission` table from this catalogue, so a key added to a guard but not here
 * cannot be granted, and a key here is always grantable.
 */
exports.ADMIN_PERMISSIONS = {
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
        description: 'View the master lists members pick from (education, occupation, religion, sub-caste, state)',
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
        description: 'View which integrations and feature flags this deployment is configured for (System status)',
    },
    'admin:manage': {
        resource: 'admin',
        action: 'manage',
        sensitive: true,
        description: 'Grant or revoke admin roles',
    },
};
exports.AdminPermissionKeySchema = zod_1.z.enum(Object.keys(exports.ADMIN_PERMISSIONS));
exports.AdminRoleSlugSchema = zod_1.z.enum(enums_js_1.ADMIN_ROLE_SLUGS);
/** The resolved `Permission` rows the seed should create. */
function permissionCatalogueRows() {
    return Object.keys(exports.ADMIN_PERMISSIONS).map((key) => {
        const value = exports.ADMIN_PERMISSIONS[key];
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
exports.AdminLoginSchema = zod_1.z
    .object({
    email: zod_1.z.string().trim().toLowerCase().email(),
    password: zod_1.z.string().min(8).max(200),
})
    .strict();
exports.AdminTokenPairSchema = zod_1.z
    .object({
    access_token: zod_1.z.string().min(1),
    refresh_token: zod_1.z.string().min(1),
    token_type: zod_1.z.literal('Bearer'),
    expires_in: zod_1.z.number().int().positive(),
})
    .strict();
exports.AdminRefreshSchema = zod_1.z.object({ refresh_token: zod_1.z.string().min(1) }).strict();
// ---------------------------------------------------------------------------
// MFA (TOTP)
// ---------------------------------------------------------------------------
/**
 * A six-digit TOTP code. The regex is the whole check: length and alphabet, no
 * arithmetic, because a wrong-but-well-formed code is a normal rejection rather
 * than a validation error.
 */
exports.AdminMfaCodeSchema = zod_1.z.string().regex(/^\d{6}$/, 'must be a six-digit code');
/**
 * The result of a password check when the administrator has MFA enabled.
 *
 * When MFA is off, login answers with a plain `AdminTokenPair` as before; when it
 * is on, it answers with this instead. `mfa_required: true` is the discriminator,
 * so a client written against the old shape sees an object it does not recognise
 * rather than a token pair it would wrongly treat as a session.
 */
exports.AdminMfaChallengeSchema = zod_1.z
    .object({
    mfa_required: zod_1.z.literal(true),
    /**
     * Which second factor is waiting. `totp` is the authenticator app; `sms` is a
     * code texted to the number on the administrator's record, used when no
     * authenticator is enrolled. The console needs this to ask for the right code
     * in the right words.
     */
    method: zod_1.z.enum(['totp', 'sms']).default('totp'),
    challenge_token: zod_1.z.string().min(1),
    expires_in: zod_1.z.number().int().positive(),
    /** Masked destination, e.g. `••••••3210`; null for the authenticator factor. */
    phone_hint: zod_1.z.string().nullable().default(null),
})
    .strict();
/** Login returns either a session or a challenge, never both. */
exports.AdminLoginResponseSchema = zod_1.z.union([exports.AdminTokenPairSchema, exports.AdminMfaChallengeSchema]);
/** Completes an MFA login: the challenge from `/login` plus a current code. */
exports.AdminMfaVerifySchema = zod_1.z
    .object({ challenge_token: zod_1.z.string().min(1), code: exports.AdminMfaCodeSchema })
    .strict();
/**
 * Enrollment step one. The server returns the secret in both raw and `otpauth://`
 * form; the confirming code travels in the `activate` call, and the secret is
 * only persisted once that code proves the authenticator was set up.
 */
exports.AdminMfaSetupViewSchema = zod_1.z
    .object({
    secret: zod_1.z.string().min(1),
    otpauth_uri: zod_1.z.string().min(1),
    enrollment_token: zod_1.z.string().min(1),
    expires_in: zod_1.z.number().int().positive(),
})
    .strict();
/** Enrollment step two: proves the authenticator holds the secret. */
exports.AdminMfaActivateSchema = zod_1.z
    .object({ enrollment_token: zod_1.z.string().min(1), code: exports.AdminMfaCodeSchema })
    .strict();
exports.AdminMfaActivateViewSchema = zod_1.z.object({ mfa_enabled: zod_1.z.literal(true) }).strict();
/** Turning MFA off requires a current code, so a stolen session is not enough. */
exports.AdminMfaDisableSchema = zod_1.z.object({ code: exports.AdminMfaCodeSchema }).strict();
exports.AdminMfaDisableViewSchema = zod_1.z.object({ mfa_enabled: zod_1.z.literal(false) }).strict();
exports.AdminPrincipalSchema = zod_1.z
    .object({
    id: zod_1.z.string().min(1),
    roles: zod_1.z.array(exports.AdminRoleSlugSchema),
})
    .strict();
/**
 * The signed-in administrator as the console reads them (`GET /admin/me`).
 *
 * `roles` come from the token, `permissions` from the database at request time —
 * the same resolution the guard performs. The console needs the resolved set
 * because it draws its sidebar from it, and a link the API would refuse is a
 * promise the console cannot keep.
 */
exports.AdminSessionViewSchema = zod_1.z
    .object({
    id: zod_1.z.string().min(1),
    email: zod_1.z.string().email(),
    name: zod_1.z.string().min(1),
    roles: zod_1.z.array(exports.AdminRoleSlugSchema),
    permissions: zod_1.z.array(exports.AdminPermissionKeySchema),
})
    .strict();
/**
 * The account lifecycle states the member list can filter on.
 *
 * Declared here rather than reused from the auth contract because this is a
 * query surface: making a new state searchable should be a deliberate edit, not
 * something a schema change elsewhere switches on by accident.
 */
exports.ADMIN_USER_STATUSES = [
    'PENDING_CATEGORY',
    'PENDING_VERIFICATION',
    'AWAITING_SETUP_FEE',
    'ACTIVE',
    'SUSPENDED',
    'DELETED',
];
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
exports.AdminListUsersQuerySchema = zod_1.z.object({
    limit: zod_1.z.coerce.number().int().positive().max(100).optional().default(20),
    cursor: zod_1.z.string().min(1).optional(),
    status: zod_1.z.enum(exports.ADMIN_USER_STATUSES).optional(),
    q: zod_1.z.string().trim().min(2).max(120).optional(),
});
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
exports.ADMIN_VERIFICATION_STATUSES = ['PENDING', 'VERIFIED', 'FAILED', 'EXPIRED'];
exports.AdminListVerificationsQuerySchema = zod_1.z.object({
    limit: zod_1.z.coerce.number().int().positive().max(100).optional().default(20),
    cursor: zod_1.z.string().min(1).optional(),
    status: zod_1.z.enum(exports.ADMIN_VERIFICATION_STATUSES).optional(),
});
/**
 * Approving or rejecting a manually uploaded identity document.
 *
 * `REJECT` must say why. The member sees the reason on their verification
 * screen, and "your document was refused" with no explanation leaves them
 * re-uploading the same file. `APPROVE` carries no note, and one sent anyway is
 * refused rather than stored, so a stale form cannot attach a complaint to a
 * check that passed.
 */
exports.AdminReviewVerificationSchema = zod_1.z
    .object({
    decision: zod_1.z.enum(['APPROVE', 'REJECT']),
    note: zod_1.z.string().trim().max(500).optional(),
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
exports.AdminCreateSchema = zod_1.z
    .object({
    email: zod_1.z.string().trim().toLowerCase().email(),
    name: zod_1.z.string().trim().min(1).max(120),
    password: zod_1.z.string().min(12).max(200),
    roles: zod_1.z.array(exports.AdminRoleSlugSchema).min(1).max(enums_js_1.ADMIN_ROLE_SLUGS.length),
    /**
     * Optional: with a number on file and no authenticator enrolled, this
     * administrator signs in with a password plus a texted code.
     */
    phone: auth_js_1.IndianMobileSchema.optional(),
})
    .strict()
    .refine((value) => new Set(value.roles).size === value.roles.length, {
    message: 'roles must not repeat',
    path: ['roles'],
});
/**
 * Sets, replaces or clears an administrator's sign-in number.
 *
 * `null` is allowed so the number can be removed: without a way back, an
 * administrator whose SIM is gone would be stuck behind a code nobody can read.
 */
exports.AdminSetPhoneSchema = zod_1.z.object({ phone: auth_js_1.IndianMobileSchema.nullable() }).strict();
exports.AdminAssignRoleSchema = zod_1.z.object({ role: exports.AdminRoleSlugSchema }).strict();
exports.AdminListAdminsQuerySchema = zod_1.z.object({
    limit: zod_1.z.coerce.number().int().positive().max(100).optional().default(20),
    cursor: zod_1.z.string().min(1).optional(),
});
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
const RupeesSchema = zod_1.z.string().regex(/^\d+(\.\d{1,2})?$/);
/**
 * Section 25: move a user between net-worth categories.
 *
 * Both fields are required. The category is *not* the numeric net worth — it is
 * a key into `net_worth_category_ref`, validated server-side, so a client cannot
 * invent a band. `reason` is mandatory because a category change is an
 * access-control decision (section 3): without a reason the audit row cannot
 * explain why a user's visibility scope changed.
 */
exports.AdminChangeCategorySchema = zod_1.z
    .object({
    category: zod_1.z.string().trim().min(1).max(64),
    reason: zod_1.z.string().trim().min(1).max(500),
})
    .strict();
/**
 * F6: undo a deletion while the row is still inside its retention window.
 *
 * The reason is mandatory for the same purpose as a category change: bringing an
 * account back is an access-control decision, and the audit row has to explain
 * it afterwards. Restoration is refused once the account has been anonymised,
 * because by then the personal data the account existed for is gone.
 */
exports.AdminRestoreUserSchema = zod_1.z
    .object({
    reason: zod_1.z.string().trim().min(1).max(500),
})
    .strict();
/**
 * Section 29: publish a new pricing version.
 *
 * `gstPercent` is a percentage (18 = 18%), converted to the stored fraction
 * server-side, because an administrator thinks in percent while the column is a
 * `Decimal(5,4)` rate. Publishing is append-only: the service closes the current
 * row and opens the next version, so historical payments keep their amount.
 */
exports.AdminPublishPricingSchema = zod_1.z
    .object({
    category: zod_1.z.string().trim().min(1).max(64),
    baseAmount: RupeesSchema,
    gstPercent: zod_1.z.number().min(0).max(100),
    note: zod_1.z.string().trim().max(280).optional(),
})
    .strict();
/**
 * Section 28: grant a contact unlock without a payment.
 *
 * One field names the profile; the owner is resolved server-side, so a caller
 * cannot grant an unlock against a user id that does not own the profile. The
 * reason is mandatory: this is the one path that discloses contact information
 * with no money behind it, and the audit is the only thing that can explain it.
 */
exports.AdminGrantUnlockSchema = zod_1.z
    .object({
    profileId: zod_1.z.string().trim().min(1),
    reason: zod_1.z.string().trim().min(1).max(500),
})
    .strict();
// ---------------------------------------------------------------------------
// Data-subject requests (sections 21, 32)
// ---------------------------------------------------------------------------
exports.AdminListDataRequestsQuerySchema = zod_1.z.object({
    status: zod_1.z.enum(enums_js_1.DATA_REQUEST_STATUSES).optional(),
    limit: zod_1.z.coerce.number().int().positive().max(100).optional().default(20),
    cursor: zod_1.z.string().min(1).optional(),
});
/**
 * Resolving a data request.
 *
 * Only `COMPLETED` and `REJECTED` are terminal, so only those are accepted: a
 * request cannot be moved back to `REQUESTED` once an administrator has touched
 * it. A rejection must carry notes, because a refused erasure request is exactly
 * the decision a data subject is entitled to see explained.
 */
exports.AdminResolveDataRequestSchema = zod_1.z
    .object({
    status: zod_1.z.enum(['COMPLETED', 'REJECTED']),
    resolutionNotes: zod_1.z.string().trim().max(2000).optional(),
})
    .strict()
    .refine((value) => value.status !== 'REJECTED' || (value.resolutionNotes ?? '').length > 0, {
    message: 'A rejection requires resolution notes',
    path: ['resolutionNotes'],
});
// ---------------------------------------------------------------------------
// Report review queue (sections 20, 30)
// ---------------------------------------------------------------------------
/** Paging plus an optional lifecycle filter for the moderation queue. */
exports.AdminListReportsQuerySchema = zod_1.z.object({
    status: zod_1.z.enum(enums_js_1.REPORT_STATUSES).optional(),
    limit: zod_1.z.coerce.number().int().positive().max(100).optional().default(20),
    cursor: zod_1.z.string().min(1).optional(),
});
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
exports.AdminReviewReportSchema = zod_1.z
    .object({
    status: zod_1.z.enum(['DISMISSED', 'ACTIONED']),
    action: zod_1.z.enum(enums_js_1.REPORT_ACTION_TYPES),
    notes: zod_1.z.string().trim().max(2000).optional(),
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
// ---------------------------------------------------------------------------
// Photo review queue (section 9)
// ---------------------------------------------------------------------------
exports.AdminListPhotosQuerySchema = zod_1.z.object({
    status: zod_1.z.enum(enums_js_1.PHOTO_STATUSES).optional().default('PENDING_REVIEW'),
    limit: zod_1.z.coerce.number().int().positive().max(100).optional().default(20),
    cursor: zod_1.z.string().min(1).optional(),
});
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
exports.AdminPhotoViewSchema = zod_1.z
    .object({
    id: zod_1.z.string().min(1),
    profile_id: zod_1.z.string().min(1),
    profile_name: zod_1.z.string().nullable(),
    /**
     * The account behind the photo, so the queue can open the profile in full
     * instead of only naming it. Nullable like `profile_name`: a photo whose
     * profile row has gone still has to be listed. It is the account id and not
     * a contact detail, which this queue still does not carry.
     */
    profile_user_id: zod_1.z.string().min(1).nullable(),
    status: zod_1.z.enum(enums_js_1.PHOTO_STATUSES),
    photo_type: zod_1.z.enum(enums_js_1.PHOTO_TYPES),
    url: zod_1.z.string().min(1),
    uploaded_at: zod_1.z.string().datetime(),
    reviewed_at: zod_1.z.string().datetime().nullable(),
    rejection_reason: zod_1.z.string().nullable(),
    reviewed_by_admin_id: zod_1.z.string().nullable(),
})
    .strict();
exports.AdminPhotoListResponseSchema = zod_1.z
    .object({
    photos: zod_1.z.array(exports.AdminPhotoViewSchema),
    nextCursor: zod_1.z.string().nullable(),
    hasMore: zod_1.z.boolean(),
    /**
     * Whether the page this was asked for is gone, so the first page is being
     * served instead. A cursor carried in a URL outlives the row it names — an
     * approved photo leaves the pending queue — and a page that silently
     * relabels itself as the first one looks like the queue that was asked
     * for. This is what lets the console say the fallback happened.
     */
    cursorReset: zod_1.z.boolean(),
})
    .strict();
/**
 * Approving or rejecting one photo.
 *
 * `REJECT` must say why: a rejection with no reason leaves the member looking at
 * a photo that simply vanished, and section 9's rejection path exists precisely
 * so they can be told. `APPROVE` carries no reason, and any sent one is refused
 * rather than stored, so a stale form cannot attach an explanation to an approval.
 */
exports.AdminReviewPhotoSchema = zod_1.z
    .object({
    decision: zod_1.z.enum(['APPROVE', 'REJECT']),
    rejection_reason: zod_1.z.string().trim().max(500).optional(),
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
// ---------------------------------------------------------------------------
// Profile review queue (section 26)
// ---------------------------------------------------------------------------
exports.AdminListProfilesQuerySchema = zod_1.z.object({
    status: zod_1.z
        .enum(['PENDING_REVIEW', 'APPROVED', 'REJECTED', 'SUSPENDED'])
        .optional()
        .default('PENDING_REVIEW'),
    /** Free text: matches the profile's name, its account's mobile, or its id. */
    q: zod_1.z.string().trim().max(80).optional(),
    limit: zod_1.z.coerce.number().int().positive().max(100).optional().default(20),
    cursor: zod_1.z.string().min(1).optional(),
});
/** Suspending a profile: the reason is kept, and the member is told. */
exports.AdminSuspendProfileSchema = zod_1.z
    .object({
    reason: zod_1.z.string().trim().min(5, 'must explain the suspension').max(500),
})
    .strict();
/**
 * A profile as the review queue shows it.
 *
 * This is the one admin view that carries profile content — the name, city and a
 * photo URL — because approving a profile *is* a judgement about that content; the
 * queue would be pointless otherwise. It still stops short of contact details:
 * those belong to `user:read`, not to profile review.
 */
exports.AdminProfileViewSchema = zod_1.z
    .object({
    id: zod_1.z.string().min(1),
    user_id: zod_1.z.string().min(1),
    name: zod_1.z.string(),
    city: zod_1.z.string().nullable(),
    age: zod_1.z.number().int().nullable(),
    status: zod_1.z.enum(['DRAFT', 'PENDING_REVIEW', 'APPROVED', 'REJECTED', 'SUSPENDED', 'DELETED']),
    photo_url: zod_1.z.string().nullable(),
    submitted_at: zod_1.z.string().datetime(),
    reviewed_at: zod_1.z.string().datetime().nullable(),
    rejection_reason: zod_1.z.string().nullable(),
})
    .strict();
exports.AdminProfileListResponseSchema = zod_1.z
    .object({
    profiles: zod_1.z.array(exports.AdminProfileViewSchema),
    nextCursor: zod_1.z.string().nullable(),
    hasMore: zod_1.z.boolean(),
    /** As on the photo queue: the page named is gone, so this is the first. */
    cursorReset: zod_1.z.boolean(),
})
    .strict();
// ---------------------------------------------------------------------------
// One profile in depth (support correction)
// ---------------------------------------------------------------------------
const nullableText = (max) => zod_1.z.string().max(max).nullable();
/**
 * One photo in the profile's read-only strip.
 *
 * `url` is a short-lived presigned GET, like the photo queue's, because the
 * console holds no storage credentials and the bucket is not public. The status
 * is shown so a photograph that is missing from discovery can be explained, not
 * so it can be decided here — approving or rejecting one is section 9's queue.
 */
exports.AdminProfilePhotoSchema = zod_1.z
    .object({
    id: zod_1.z.string().min(1),
    url: zod_1.z.string().min(1),
    status: zod_1.z.enum(enums_js_1.PHOTO_STATUSES),
    photo_type: zod_1.z.enum(enums_js_1.PHOTO_TYPES),
    is_primary: zod_1.z.boolean(),
    uploaded_at: zod_1.z.string().datetime(),
    rejection_reason: zod_1.z.string().nullable(),
})
    .strict();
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
exports.AdminProfileDetailSchema = zod_1.z
    .object({
    id: zod_1.z.string().min(1),
    user_id: zod_1.z.string().min(1),
    status: zod_1.z.enum(enums_js_1.PROFILE_STATUSES),
    visibility: zod_1.z.enum(enums_js_1.PROFILE_VISIBILITIES),
    photos: zod_1.z.array(exports.AdminProfilePhotoSchema),
    first_name: zod_1.z.string(),
    last_name: zod_1.z.string().nullable(),
    gender: zod_1.z.enum(enums_js_1.GENDERS),
    date_of_birth: zod_1.z.string(),
    time_of_birth: zod_1.z.string().nullable(),
    place_of_birth: zod_1.z.string().nullable(),
    height_cm: zod_1.z.number().int().nullable(),
    weight_kg: zod_1.z.number().int().nullable(),
    marital_status: zod_1.z.string().nullable(),
    physical_status: zod_1.z.string().nullable(),
    religion: zod_1.z.string().nullable(),
    sub_caste: zod_1.z.string().nullable(),
    community: zod_1.z.string().nullable(),
    mother_tongue: zod_1.z.string().nullable(),
    languages_known: zod_1.z.array(zod_1.z.string()),
    swagotra: zod_1.z.string().nullable(),
    maternal_gothra: zod_1.z.string().nullable(),
    rashi: zod_1.z.string().nullable(),
    nakshatra: zod_1.z.string().nullable(),
    gan: zod_1.z.string().nullable(),
    manglik_status: zod_1.z.string().nullable(),
    education: zod_1.z.string().nullable(),
    profession: zod_1.z.string().nullable(),
    employed_in: zod_1.z.string().nullable(),
    company: zod_1.z.string().nullable(),
    annual_income: zod_1.z.string().nullable(),
    work_location: zod_1.z.string().nullable(),
    fathers_occupation: zod_1.z.string().nullable(),
    mothers_occupation: zod_1.z.string().nullable(),
    siblings: zod_1.z.string().nullable(),
    family_location: zod_1.z.string().nullable(),
    family_description: zod_1.z.string().nullable(),
    family_value: zod_1.z.string().nullable(),
    family_type: zod_1.z.string().nullable(),
    family_status: zod_1.z.string().nullable(),
    native_place: zod_1.z.string().nullable(),
    brothers_count: zod_1.z.number().int().nullable(),
    brothers_married_count: zod_1.z.number().int().nullable(),
    sisters_count: zod_1.z.number().int().nullable(),
    sisters_married_count: zod_1.z.number().int().nullable(),
    food_preference: zod_1.z.string().nullable(),
    smoking: zod_1.z.string().nullable(),
    drinking: zod_1.z.string().nullable(),
    about_me: zod_1.z.string().nullable(),
    hobbies: zod_1.z.array(zod_1.z.string()),
    favourite_music: zod_1.z.array(zod_1.z.string()),
    sports: zod_1.z.array(zod_1.z.string()),
    favourite_food: zod_1.z.array(zod_1.z.string()),
    country: zod_1.z.string().nullable(),
    state: zod_1.z.string().nullable(),
    district: zod_1.z.string().nullable(),
    city: zod_1.z.string().nullable(),
    submitted_at: zod_1.z.string().datetime(),
    approved_at: zod_1.z.string().datetime().nullable(),
    rejected_at: zod_1.z.string().datetime().nullable(),
    rejection_reason: zod_1.z.string().nullable(),
    updated_at: zod_1.z.string().datetime(),
})
    .strict();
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
exports.AdminProfileUpdateSchema = zod_1.z
    .object({
    reason: zod_1.z.string().trim().min(1).max(500),
    first_name: zod_1.z.string().trim().min(1).max(80).optional(),
    last_name: nullableText(80).optional(),
    date_of_birth: zod_1.z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/, 'must be an ISO date (YYYY-MM-DD)')
        .optional(),
    height_cm: zod_1.z.number().int().min(90).max(250).nullable().optional(),
    weight_kg: zod_1.z.number().int().min(25).max(300).nullable().optional(),
    marital_status: zod_1.z.enum(enums_js_1.MARITAL_STATUSES).nullable().optional(),
    physical_status: zod_1.z.enum(profile_details_js_1.PHYSICAL_STATUSES).nullable().optional(),
    religion: nullableText(80).optional(),
    sub_caste: nullableText(80).optional(),
    mother_tongue: nullableText(60).optional(),
    languages_known: profile_details_js_1.ProfileDetailListSchema.optional(),
    swagotra: nullableText(60).optional(),
    maternal_gothra: nullableText(60).optional(),
    rashi: nullableText(40).optional(),
    nakshatra: nullableText(40).optional(),
    gan: nullableText(60).optional(),
    manglik_status: zod_1.z.enum(profile_details_js_1.KUJA_DOSHAM_VALUES).nullable().optional(),
    employed_in: zod_1.z.enum(profile_details_js_1.EMPLOYED_IN).nullable().optional(),
    company: nullableText(120).optional(),
    annual_income: nullableText(60).optional(),
    work_location: nullableText(120).optional(),
    fathers_occupation: nullableText(120).optional(),
    mothers_occupation: nullableText(120).optional(),
    siblings: nullableText(120).optional(),
    family_location: nullableText(120).optional(),
    family_description: nullableText(2000).optional(),
    family_value: zod_1.z.enum(profile_details_js_1.FAMILY_VALUES).nullable().optional(),
    family_type: zod_1.z.enum(profile_details_js_1.FAMILY_TYPES).nullable().optional(),
    family_status: zod_1.z.enum(profile_details_js_1.FAMILY_STATUSES).nullable().optional(),
    native_place: nullableText(120).optional(),
    brothers_count: zod_1.z.number().int().min(0).max(20).nullable().optional(),
    brothers_married_count: zod_1.z.number().int().min(0).max(20).nullable().optional(),
    sisters_count: zod_1.z.number().int().min(0).max(20).nullable().optional(),
    sisters_married_count: zod_1.z.number().int().min(0).max(20).nullable().optional(),
    food_preference: zod_1.z.enum(profile_details_js_1.EATING_HABITS).nullable().optional(),
    smoking: zod_1.z.enum(profile_details_js_1.SMOKING_HABITS).nullable().optional(),
    drinking: zod_1.z.enum(profile_details_js_1.DRINKING_HABITS).nullable().optional(),
    about_me: zod_1.z
        .string()
        .trim()
        .min(50, 'must be at least 50 characters')
        .max(2000)
        .nullable()
        .optional(),
    hobbies: profile_details_js_1.ProfileDetailListSchema.optional(),
    favourite_music: profile_details_js_1.ProfileDetailListSchema.optional(),
    sports: profile_details_js_1.ProfileDetailListSchema.optional(),
    favourite_food: profile_details_js_1.ProfileDetailListSchema.optional(),
    country: zod_1.z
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
exports.AdminRejectProfileSchema = zod_1.z
    .object({
    rejection_reason: zod_1.z.string().trim().min(1).max(500),
})
    .strict();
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
exports.AdminMasterListValueViewSchema = zod_1.z
    .object({
    id: zod_1.z.string().min(1),
    value: zod_1.z.string().min(1),
    group: zod_1.z.string().nullable(),
    is_active: zod_1.z.boolean(),
    sort_order: zod_1.z.number().int(),
})
    .strict();
exports.AdminMasterListViewSchema = zod_1.z
    .object({
    key: master_data_js_1.MasterListKeySchema,
    label: zod_1.z.string().min(1),
    is_active: zod_1.z.boolean(),
    values: zod_1.z.array(exports.AdminMasterListValueViewSchema),
})
    .strict();
exports.AdminMasterListsResponseSchema = zod_1.z
    .object({ lists: zod_1.z.array(exports.AdminMasterListViewSchema) })
    .strict();
/**
 * The length limit on a value or a section label.
 *
 * Generous compared with what the client's lists actually contain (the longest
 * occupation is well under half of it) but short enough that a pasted paragraph
 * is refused rather than rendered into a picker.
 */
exports.MASTER_LIST_VALUE_MAX_LENGTH = 80;
const MasterListEntrySchema = zod_1.z.string().trim().min(1).max(exports.MASTER_LIST_VALUE_MAX_LENGTH);
/**
 * Adding a value.
 *
 * `group` is optional here and decided by the service against the list itself:
 * a list that has sections requires one, a flat list refuses one, and the
 * sub-caste list only accepts a religion. Encoding those rules in the schema
 * would mean duplicating the list data into the contract.
 */
exports.AdminCreateMasterListValueSchema = zod_1.z
    .object({
    value: MasterListEntrySchema,
    group: MasterListEntrySchema.optional(),
})
    .strict();
/**
 * Renaming a value, or retiring/restoring it.
 *
 * Renaming is what fixes a client spelling ("Orissa" to "Odisha"): profiles
 * reference the row by id, so the new label is what every member sees without a
 * data migration. A group is deliberately not editable — moving a sub-caste to
 * another religion is a different fact, not a correction.
 */
exports.AdminUpdateMasterListValueSchema = zod_1.z
    .object({
    value: MasterListEntrySchema.optional(),
    is_active: zod_1.z.boolean().optional(),
})
    .strict()
    .refine((input) => input.value !== undefined || input.is_active !== undefined, {
    message: 'Nothing to change',
});
//# sourceMappingURL=admin.js.map