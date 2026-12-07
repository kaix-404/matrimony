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
import type { IdentityVerificationProvider, IdentityVerificationVendor } from './verification.js';
import { type AdminRoleSlug, type DataRequestStatus, type DataRequestType, type ReportActionType, type ReportStatus } from '../enums.js';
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
export declare const ADMIN_PERMISSIONS: {
    readonly 'user:read': {
        readonly resource: "user";
        readonly action: "read";
        readonly sensitive: false;
        readonly description: "View user accounts";
    };
    readonly 'user:suspend': {
        readonly resource: "user";
        readonly action: "suspend";
        readonly sensitive: true;
        readonly description: "Suspend an account";
    };
    readonly 'user:delete': {
        readonly resource: "user";
        readonly action: "delete";
        readonly sensitive: true;
        readonly description: "Delete an account";
    };
    readonly 'user:change_category': {
        readonly resource: "user";
        readonly action: "change_category";
        readonly sensitive: true;
        readonly description: "Move a user between net-worth categories (F2(a): Super Admin only)";
    };
    readonly 'user:restore': {
        readonly resource: "user";
        readonly action: "restore";
        readonly sensitive: true;
        readonly description: "Bring a closed account back during its retention window (F6)";
    };
    readonly 'profile:read': {
        readonly resource: "profile";
        readonly action: "read";
        readonly sensitive: false;
        readonly description: "View profiles";
    };
    readonly 'profile:approve': {
        readonly resource: "profile";
        readonly action: "approve";
        readonly sensitive: false;
        readonly description: "Approve a profile";
    };
    readonly 'profile:reject': {
        readonly resource: "profile";
        readonly action: "reject";
        readonly sensitive: false;
        readonly description: "Reject a profile";
    };
    readonly 'profile:suspend': {
        readonly resource: "profile";
        readonly action: "suspend";
        readonly sensitive: true;
        readonly description: "Suspend a profile";
    };
    readonly 'profile:update': {
        readonly resource: "profile";
        readonly action: "update";
        readonly sensitive: true;
        readonly description: "Correct a member profile's details (always audited)";
    };
    readonly 'photo:review': {
        readonly resource: "photo";
        readonly action: "review";
        readonly sensitive: false;
        readonly description: "Approve or reject a photo";
    };
    readonly 'payment:read': {
        readonly resource: "payment";
        readonly action: "read";
        readonly sensitive: false;
        readonly description: "View payments";
    };
    readonly 'payment:refund': {
        readonly resource: "payment";
        readonly action: "refund";
        readonly sensitive: true;
        readonly description: "Refund a payment";
    };
    readonly 'unlock:read': {
        readonly resource: "unlock";
        readonly action: "read";
        readonly sensitive: false;
        readonly description: "View contact unlocks";
    };
    readonly 'unlock:grant': {
        readonly resource: "unlock";
        readonly action: "grant";
        readonly sensitive: true;
        readonly description: "Grant an unlock without payment (F2(a): Super Admin only, always audited)";
    };
    readonly 'report:review': {
        readonly resource: "report";
        readonly action: "review";
        readonly sensitive: false;
        readonly description: "Review and resolve a report";
    };
    readonly 'pricing:read': {
        readonly resource: "pricing";
        readonly action: "read";
        readonly sensitive: false;
        readonly description: "View pricing versions";
    };
    readonly 'pricing:write': {
        readonly resource: "pricing";
        readonly action: "write";
        readonly sensitive: true;
        readonly description: "Publish a pricing version (F2(a): Super Admin only)";
    };
    readonly 'notification:send': {
        readonly resource: "notification";
        readonly action: "send";
        readonly sensitive: false;
        readonly description: "Compose and send an announcement";
    };
    readonly 'audit:read': {
        readonly resource: "audit";
        readonly action: "read";
        readonly sensitive: false;
        readonly description: "Read the audit log";
    };
    readonly 'data_request:handle': {
        readonly resource: "data_request";
        readonly action: "handle";
        readonly sensitive: true;
        readonly description: "Fulfil a data export/erasure request";
    };
    readonly 'identity_verify:read': {
        readonly resource: "identity_verify";
        readonly action: "read";
        readonly sensitive: false;
        readonly description: "View members' identity-verification state and failure reasons";
    };
    readonly 'identity_verify:review': {
        readonly resource: "identity_verify";
        readonly action: "review";
        readonly sensitive: true;
        readonly description: "Approve or reject an identity verification";
    };
    readonly 'master_data:read': {
        readonly resource: "master_data";
        readonly action: "read";
        readonly sensitive: false;
        readonly description: "View the master lists members pick from (education, occupation, religion, sub-caste, state)";
    };
    readonly 'master_data:write': {
        readonly resource: "master_data";
        readonly action: "write";
        readonly sensitive: true;
        readonly description: "Add, rename or retire a master-list value";
    };
    readonly 'system:read': {
        readonly resource: "system";
        readonly action: "read";
        readonly sensitive: false;
        readonly description: "View which integrations and feature flags this deployment is configured for (System status)";
    };
    readonly 'admin:manage': {
        readonly resource: "admin";
        readonly action: "manage";
        readonly sensitive: true;
        readonly description: "Grant or revoke admin roles";
    };
};
/** Every valid permission key. A guard can require nothing outside this union. */
export type AdminPermissionKey = keyof typeof ADMIN_PERMISSIONS;
export declare const AdminPermissionKeySchema: z.ZodEnum<["user:read" | "user:suspend" | "user:delete" | "user:change_category" | "user:restore" | "profile:read" | "profile:approve" | "profile:reject" | "profile:suspend" | "profile:update" | "photo:review" | "payment:read" | "payment:refund" | "unlock:read" | "unlock:grant" | "report:review" | "pricing:read" | "pricing:write" | "notification:send" | "audit:read" | "data_request:handle" | "identity_verify:read" | "identity_verify:review" | "master_data:read" | "master_data:write" | "system:read" | "admin:manage", ...("user:read" | "user:suspend" | "user:delete" | "user:change_category" | "user:restore" | "profile:read" | "profile:approve" | "profile:reject" | "profile:suspend" | "profile:update" | "photo:review" | "payment:read" | "payment:refund" | "unlock:read" | "unlock:grant" | "report:review" | "pricing:read" | "pricing:write" | "notification:send" | "audit:read" | "data_request:handle" | "identity_verify:read" | "identity_verify:review" | "master_data:read" | "master_data:write" | "system:read" | "admin:manage")[]]>;
export declare const AdminRoleSlugSchema: z.ZodEnum<["SUPER_ADMIN", "ADMIN", "MODERATION_ADMIN", "FINANCE_ADMIN"]>;
/** The resolved `Permission` rows the seed should create. */
export declare function permissionCatalogueRows(): Array<{
    key: AdminPermissionKey;
    resource: string;
    action: string;
    description: string;
    isSensitive: boolean;
}>;
/**
 * Admins authenticate with email and password, unlike members (section 6).
 *
 * The minimum password length is enforced here so the API and any admin client
 * reject the same short secret; the record itself stores only a hash.
 */
export declare const AdminLoginSchema: z.ZodObject<{
    email: z.ZodString;
    password: z.ZodString;
}, "strict", z.ZodTypeAny, {
    email: string;
    password: string;
}, {
    email: string;
    password: string;
}>;
export type AdminLoginInput = z.infer<typeof AdminLoginSchema>;
export declare const AdminTokenPairSchema: z.ZodObject<{
    access_token: z.ZodString;
    refresh_token: z.ZodString;
    token_type: z.ZodLiteral<"Bearer">;
    expires_in: z.ZodNumber;
}, "strict", z.ZodTypeAny, {
    access_token: string;
    refresh_token: string;
    token_type: "Bearer";
    expires_in: number;
}, {
    access_token: string;
    refresh_token: string;
    token_type: "Bearer";
    expires_in: number;
}>;
export type AdminTokenPair = z.infer<typeof AdminTokenPairSchema>;
export declare const AdminRefreshSchema: z.ZodObject<{
    refresh_token: z.ZodString;
}, "strict", z.ZodTypeAny, {
    refresh_token: string;
}, {
    refresh_token: string;
}>;
export type AdminRefreshInput = z.infer<typeof AdminRefreshSchema>;
/**
 * A six-digit TOTP code. The regex is the whole check: length and alphabet, no
 * arithmetic, because a wrong-but-well-formed code is a normal rejection rather
 * than a validation error.
 */
export declare const AdminMfaCodeSchema: z.ZodString;
export type AdminMfaCode = z.infer<typeof AdminMfaCodeSchema>;
/**
 * The result of a password check when the administrator has MFA enabled.
 *
 * When MFA is off, login answers with a plain `AdminTokenPair` as before; when it
 * is on, it answers with this instead. `mfa_required: true` is the discriminator,
 * so a client written against the old shape sees an object it does not recognise
 * rather than a token pair it would wrongly treat as a session.
 */
export declare const AdminMfaChallengeSchema: z.ZodObject<{
    mfa_required: z.ZodLiteral<true>;
    /**
     * Which second factor is waiting. `totp` is the authenticator app; `sms` is a
     * code texted to the number on the administrator's record, used when no
     * authenticator is enrolled. The console needs this to ask for the right code
     * in the right words.
     */
    method: z.ZodDefault<z.ZodEnum<["totp", "sms"]>>;
    challenge_token: z.ZodString;
    expires_in: z.ZodNumber;
    /** Masked destination, e.g. `••••••3210`; null for the authenticator factor. */
    phone_hint: z.ZodDefault<z.ZodNullable<z.ZodString>>;
}, "strict", z.ZodTypeAny, {
    expires_in: number;
    mfa_required: true;
    method: "totp" | "sms";
    challenge_token: string;
    phone_hint: string | null;
}, {
    expires_in: number;
    mfa_required: true;
    challenge_token: string;
    method?: "totp" | "sms" | undefined;
    phone_hint?: string | null | undefined;
}>;
export type AdminMfaChallenge = z.infer<typeof AdminMfaChallengeSchema>;
/** Login returns either a session or a challenge, never both. */
export declare const AdminLoginResponseSchema: z.ZodUnion<[z.ZodObject<{
    access_token: z.ZodString;
    refresh_token: z.ZodString;
    token_type: z.ZodLiteral<"Bearer">;
    expires_in: z.ZodNumber;
}, "strict", z.ZodTypeAny, {
    access_token: string;
    refresh_token: string;
    token_type: "Bearer";
    expires_in: number;
}, {
    access_token: string;
    refresh_token: string;
    token_type: "Bearer";
    expires_in: number;
}>, z.ZodObject<{
    mfa_required: z.ZodLiteral<true>;
    /**
     * Which second factor is waiting. `totp` is the authenticator app; `sms` is a
     * code texted to the number on the administrator's record, used when no
     * authenticator is enrolled. The console needs this to ask for the right code
     * in the right words.
     */
    method: z.ZodDefault<z.ZodEnum<["totp", "sms"]>>;
    challenge_token: z.ZodString;
    expires_in: z.ZodNumber;
    /** Masked destination, e.g. `••••••3210`; null for the authenticator factor. */
    phone_hint: z.ZodDefault<z.ZodNullable<z.ZodString>>;
}, "strict", z.ZodTypeAny, {
    expires_in: number;
    mfa_required: true;
    method: "totp" | "sms";
    challenge_token: string;
    phone_hint: string | null;
}, {
    expires_in: number;
    mfa_required: true;
    challenge_token: string;
    method?: "totp" | "sms" | undefined;
    phone_hint?: string | null | undefined;
}>]>;
export type AdminLoginResponse = z.infer<typeof AdminLoginResponseSchema>;
/** Completes an MFA login: the challenge from `/login` plus a current code. */
export declare const AdminMfaVerifySchema: z.ZodObject<{
    challenge_token: z.ZodString;
    code: z.ZodString;
}, "strict", z.ZodTypeAny, {
    code: string;
    challenge_token: string;
}, {
    code: string;
    challenge_token: string;
}>;
export type AdminMfaVerifyInput = z.infer<typeof AdminMfaVerifySchema>;
/**
 * Enrollment step one. The server returns the secret in both raw and `otpauth://`
 * form; the confirming code travels in the `activate` call, and the secret is
 * only persisted once that code proves the authenticator was set up.
 */
export declare const AdminMfaSetupViewSchema: z.ZodObject<{
    secret: z.ZodString;
    otpauth_uri: z.ZodString;
    enrollment_token: z.ZodString;
    expires_in: z.ZodNumber;
}, "strict", z.ZodTypeAny, {
    expires_in: number;
    secret: string;
    otpauth_uri: string;
    enrollment_token: string;
}, {
    expires_in: number;
    secret: string;
    otpauth_uri: string;
    enrollment_token: string;
}>;
export type AdminMfaSetupView = z.infer<typeof AdminMfaSetupViewSchema>;
/** Enrollment step two: proves the authenticator holds the secret. */
export declare const AdminMfaActivateSchema: z.ZodObject<{
    enrollment_token: z.ZodString;
    code: z.ZodString;
}, "strict", z.ZodTypeAny, {
    code: string;
    enrollment_token: string;
}, {
    code: string;
    enrollment_token: string;
}>;
export type AdminMfaActivateInput = z.infer<typeof AdminMfaActivateSchema>;
export declare const AdminMfaActivateViewSchema: z.ZodObject<{
    mfa_enabled: z.ZodLiteral<true>;
}, "strict", z.ZodTypeAny, {
    mfa_enabled: true;
}, {
    mfa_enabled: true;
}>;
export type AdminMfaActivateView = z.infer<typeof AdminMfaActivateViewSchema>;
/** Turning MFA off requires a current code, so a stolen session is not enough. */
export declare const AdminMfaDisableSchema: z.ZodObject<{
    code: z.ZodString;
}, "strict", z.ZodTypeAny, {
    code: string;
}, {
    code: string;
}>;
export type AdminMfaDisableInput = z.infer<typeof AdminMfaDisableSchema>;
export declare const AdminMfaDisableViewSchema: z.ZodObject<{
    mfa_enabled: z.ZodLiteral<false>;
}, "strict", z.ZodTypeAny, {
    mfa_enabled: false;
}, {
    mfa_enabled: false;
}>;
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
export declare const AdminPrincipalSchema: z.ZodObject<{
    id: z.ZodString;
    roles: z.ZodArray<z.ZodEnum<["SUPER_ADMIN", "ADMIN", "MODERATION_ADMIN", "FINANCE_ADMIN"]>, "many">;
}, "strict", z.ZodTypeAny, {
    id: string;
    roles: ("SUPER_ADMIN" | "ADMIN" | "MODERATION_ADMIN" | "FINANCE_ADMIN")[];
}, {
    id: string;
    roles: ("SUPER_ADMIN" | "ADMIN" | "MODERATION_ADMIN" | "FINANCE_ADMIN")[];
}>;
export type AdminPrincipalShape = z.infer<typeof AdminPrincipalSchema>;
/**
 * The signed-in administrator as the console reads them (`GET /admin/me`).
 *
 * `roles` come from the token, `permissions` from the database at request time —
 * the same resolution the guard performs. The console needs the resolved set
 * because it draws its sidebar from it, and a link the API would refuse is a
 * promise the console cannot keep.
 */
export declare const AdminSessionViewSchema: z.ZodObject<{
    id: z.ZodString;
    email: z.ZodString;
    name: z.ZodString;
    roles: z.ZodArray<z.ZodEnum<["SUPER_ADMIN", "ADMIN", "MODERATION_ADMIN", "FINANCE_ADMIN"]>, "many">;
    permissions: z.ZodArray<z.ZodEnum<["user:read" | "user:suspend" | "user:delete" | "user:change_category" | "user:restore" | "profile:read" | "profile:approve" | "profile:reject" | "profile:suspend" | "profile:update" | "photo:review" | "payment:read" | "payment:refund" | "unlock:read" | "unlock:grant" | "report:review" | "pricing:read" | "pricing:write" | "notification:send" | "audit:read" | "data_request:handle" | "identity_verify:read" | "identity_verify:review" | "master_data:read" | "master_data:write" | "system:read" | "admin:manage", ...("user:read" | "user:suspend" | "user:delete" | "user:change_category" | "user:restore" | "profile:read" | "profile:approve" | "profile:reject" | "profile:suspend" | "profile:update" | "photo:review" | "payment:read" | "payment:refund" | "unlock:read" | "unlock:grant" | "report:review" | "pricing:read" | "pricing:write" | "notification:send" | "audit:read" | "data_request:handle" | "identity_verify:read" | "identity_verify:review" | "master_data:read" | "master_data:write" | "system:read" | "admin:manage")[]]>, "many">;
}, "strict", z.ZodTypeAny, {
    name: string;
    email: string;
    id: string;
    roles: ("SUPER_ADMIN" | "ADMIN" | "MODERATION_ADMIN" | "FINANCE_ADMIN")[];
    permissions: ("user:read" | "user:suspend" | "user:delete" | "user:change_category" | "user:restore" | "profile:read" | "profile:approve" | "profile:reject" | "profile:suspend" | "profile:update" | "photo:review" | "payment:read" | "payment:refund" | "unlock:read" | "unlock:grant" | "report:review" | "pricing:read" | "pricing:write" | "notification:send" | "audit:read" | "data_request:handle" | "identity_verify:read" | "identity_verify:review" | "master_data:read" | "master_data:write" | "system:read" | "admin:manage")[];
}, {
    name: string;
    email: string;
    id: string;
    roles: ("SUPER_ADMIN" | "ADMIN" | "MODERATION_ADMIN" | "FINANCE_ADMIN")[];
    permissions: ("user:read" | "user:suspend" | "user:delete" | "user:change_category" | "user:restore" | "profile:read" | "profile:approve" | "profile:reject" | "profile:suspend" | "profile:update" | "photo:review" | "payment:read" | "payment:refund" | "unlock:read" | "unlock:grant" | "report:review" | "pricing:read" | "pricing:write" | "notification:send" | "audit:read" | "data_request:handle" | "identity_verify:read" | "identity_verify:review" | "master_data:read" | "master_data:write" | "system:read" | "admin:manage")[];
}>;
export type AdminSessionView = z.infer<typeof AdminSessionViewSchema>;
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
    profile: {
        id: string;
        status: string;
        visibility: string;
    } | null;
}
/**
 * The account lifecycle states the member list can filter on.
 *
 * Declared here rather than reused from the auth contract because this is a
 * query surface: making a new state searchable should be a deliberate edit, not
 * something a schema change elsewhere switches on by accident.
 */
export declare const ADMIN_USER_STATUSES: readonly ["PENDING_CATEGORY", "PENDING_VERIFICATION", "AWAITING_SETUP_FEE", "ACTIVE", "SUSPENDED", "DELETED"];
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
export declare const AdminListUsersQuerySchema: z.ZodObject<{
    limit: z.ZodDefault<z.ZodOptional<z.ZodNumber>>;
    cursor: z.ZodOptional<z.ZodString>;
    status: z.ZodOptional<z.ZodEnum<["PENDING_CATEGORY", "PENDING_VERIFICATION", "AWAITING_SETUP_FEE", "ACTIVE", "SUSPENDED", "DELETED"]>>;
    q: z.ZodOptional<z.ZodString>;
}, "strip", z.ZodTypeAny, {
    limit: number;
    status?: "SUSPENDED" | "DELETED" | "ACTIVE" | "PENDING_CATEGORY" | "PENDING_VERIFICATION" | "AWAITING_SETUP_FEE" | undefined;
    cursor?: string | undefined;
    q?: string | undefined;
}, {
    status?: "SUSPENDED" | "DELETED" | "ACTIVE" | "PENDING_CATEGORY" | "PENDING_VERIFICATION" | "AWAITING_SETUP_FEE" | undefined;
    cursor?: string | undefined;
    limit?: number | undefined;
    q?: string | undefined;
}>;
export type AdminListUsersQuery = z.infer<typeof AdminListUsersQuerySchema>;
/**
 * The four states a stored row can hold.
 *
 * `NOT_STARTED` is deliberately absent. It is the answer the member-facing status
 * endpoint gives for an account with no verification row at all, so it is not a
 * value this list can filter on — asking for it could only ever return nothing.
 */
export declare const ADMIN_VERIFICATION_STATUSES: readonly ["PENDING", "VERIFIED", "FAILED", "EXPIRED"];
export type AdminVerificationStatus = (typeof ADMIN_VERIFICATION_STATUSES)[number];
export declare const AdminListVerificationsQuerySchema: z.ZodObject<{
    limit: z.ZodDefault<z.ZodOptional<z.ZodNumber>>;
    cursor: z.ZodOptional<z.ZodString>;
    status: z.ZodOptional<z.ZodEnum<["PENDING", "VERIFIED", "FAILED", "EXPIRED"]>>;
}, "strip", z.ZodTypeAny, {
    limit: number;
    status?: "PENDING" | "FAILED" | "EXPIRED" | "VERIFIED" | undefined;
    cursor?: string | undefined;
}, {
    status?: "PENDING" | "FAILED" | "EXPIRED" | "VERIFIED" | undefined;
    cursor?: string | undefined;
    limit?: number | undefined;
}>;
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
export declare const AdminReviewVerificationSchema: z.ZodEffects<z.ZodEffects<z.ZodObject<{
    decision: z.ZodEnum<["APPROVE", "REJECT"]>;
    note: z.ZodOptional<z.ZodString>;
}, "strict", z.ZodTypeAny, {
    decision: "APPROVE" | "REJECT";
    note?: string | undefined;
}, {
    decision: "APPROVE" | "REJECT";
    note?: string | undefined;
}>, {
    decision: "APPROVE" | "REJECT";
    note?: string | undefined;
}, {
    decision: "APPROVE" | "REJECT";
    note?: string | undefined;
}>, {
    decision: "APPROVE" | "REJECT";
    note?: string | undefined;
}, {
    decision: "APPROVE" | "REJECT";
    note?: string | undefined;
}>;
export type AdminReviewVerificationInput = z.infer<typeof AdminReviewVerificationSchema>;
/**
 * Creating an administrator.
 *
 * The password floor is 12 here, above the 8 on login: a login only has to match
 * an existing secret, while a create is where a weak secret is first accepted,
 * and a weak admin credential is the single most valuable thing to guess. At
 * least one role is required — an administrator with no role can sign in and do
 * nothing, which is a support ticket rather than an account.
 */
export declare const AdminCreateSchema: z.ZodEffects<z.ZodObject<{
    email: z.ZodString;
    name: z.ZodString;
    password: z.ZodString;
    roles: z.ZodArray<z.ZodEnum<["SUPER_ADMIN", "ADMIN", "MODERATION_ADMIN", "FINANCE_ADMIN"]>, "many">;
    /**
     * Optional: with a number on file and no authenticator enrolled, this
     * administrator signs in with a password plus a texted code.
     */
    phone: z.ZodOptional<z.ZodEffects<z.ZodEffects<z.ZodEffects<z.ZodString, string, string>, string, string>, string, string>>;
}, "strict", z.ZodTypeAny, {
    name: string;
    email: string;
    password: string;
    roles: ("SUPER_ADMIN" | "ADMIN" | "MODERATION_ADMIN" | "FINANCE_ADMIN")[];
    phone?: string | undefined;
}, {
    name: string;
    email: string;
    password: string;
    roles: ("SUPER_ADMIN" | "ADMIN" | "MODERATION_ADMIN" | "FINANCE_ADMIN")[];
    phone?: string | undefined;
}>, {
    name: string;
    email: string;
    password: string;
    roles: ("SUPER_ADMIN" | "ADMIN" | "MODERATION_ADMIN" | "FINANCE_ADMIN")[];
    phone?: string | undefined;
}, {
    name: string;
    email: string;
    password: string;
    roles: ("SUPER_ADMIN" | "ADMIN" | "MODERATION_ADMIN" | "FINANCE_ADMIN")[];
    phone?: string | undefined;
}>;
export type AdminCreateInput = z.infer<typeof AdminCreateSchema>;
/**
 * Sets, replaces or clears an administrator's sign-in number.
 *
 * `null` is allowed so the number can be removed: without a way back, an
 * administrator whose SIM is gone would be stuck behind a code nobody can read.
 */
export declare const AdminSetPhoneSchema: z.ZodObject<{
    phone: z.ZodNullable<z.ZodEffects<z.ZodEffects<z.ZodEffects<z.ZodString, string, string>, string, string>, string, string>>;
}, "strict", z.ZodTypeAny, {
    phone: string | null;
}, {
    phone: string | null;
}>;
export type AdminSetPhoneInput = z.infer<typeof AdminSetPhoneSchema>;
export declare const AdminAssignRoleSchema: z.ZodObject<{
    role: z.ZodEnum<["SUPER_ADMIN", "ADMIN", "MODERATION_ADMIN", "FINANCE_ADMIN"]>;
}, "strict", z.ZodTypeAny, {
    role: "SUPER_ADMIN" | "ADMIN" | "MODERATION_ADMIN" | "FINANCE_ADMIN";
}, {
    role: "SUPER_ADMIN" | "ADMIN" | "MODERATION_ADMIN" | "FINANCE_ADMIN";
}>;
export type AdminAssignRoleInput = z.infer<typeof AdminAssignRoleSchema>;
export declare const AdminListAdminsQuerySchema: z.ZodObject<{
    limit: z.ZodDefault<z.ZodOptional<z.ZodNumber>>;
    cursor: z.ZodOptional<z.ZodString>;
}, "strip", z.ZodTypeAny, {
    limit: number;
    cursor?: string | undefined;
}, {
    cursor?: string | undefined;
    limit?: number | undefined;
}>;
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
/**
 * Section 25: move a user between net-worth categories.
 *
 * Both fields are required. The category is *not* the numeric net worth — it is
 * a key into `net_worth_category_ref`, validated server-side, so a client cannot
 * invent a band. `reason` is mandatory because a category change is an
 * access-control decision (section 3): without a reason the audit row cannot
 * explain why a user's visibility scope changed.
 */
export declare const AdminChangeCategorySchema: z.ZodObject<{
    category: z.ZodString;
    reason: z.ZodString;
}, "strict", z.ZodTypeAny, {
    category: string;
    reason: string;
}, {
    category: string;
    reason: string;
}>;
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
export declare const AdminRestoreUserSchema: z.ZodObject<{
    reason: z.ZodString;
}, "strict", z.ZodTypeAny, {
    reason: string;
}, {
    reason: string;
}>;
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
export declare const AdminPublishPricingSchema: z.ZodObject<{
    category: z.ZodString;
    baseAmount: z.ZodString;
    gstPercent: z.ZodNumber;
    note: z.ZodOptional<z.ZodString>;
}, "strict", z.ZodTypeAny, {
    category: string;
    baseAmount: string;
    gstPercent: number;
    note?: string | undefined;
}, {
    category: string;
    baseAmount: string;
    gstPercent: number;
    note?: string | undefined;
}>;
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
export declare const AdminGrantUnlockSchema: z.ZodObject<{
    profileId: z.ZodString;
    reason: z.ZodString;
}, "strict", z.ZodTypeAny, {
    reason: string;
    profileId: string;
}, {
    reason: string;
    profileId: string;
}>;
export type AdminGrantUnlockInput = z.infer<typeof AdminGrantUnlockSchema>;
export interface AdminGrantUnlockView {
    profileId: string;
    targetUserId: string;
    grantedAt: string;
    expiresAt: string;
    reason: string;
}
export declare const AdminListDataRequestsQuerySchema: z.ZodObject<{
    status: z.ZodOptional<z.ZodEnum<["REQUESTED", "IN_PROGRESS", "COMPLETED", "REJECTED"]>>;
    limit: z.ZodDefault<z.ZodOptional<z.ZodNumber>>;
    cursor: z.ZodOptional<z.ZodString>;
}, "strip", z.ZodTypeAny, {
    limit: number;
    status?: "REJECTED" | "REQUESTED" | "IN_PROGRESS" | "COMPLETED" | undefined;
    cursor?: string | undefined;
}, {
    status?: "REJECTED" | "REQUESTED" | "IN_PROGRESS" | "COMPLETED" | undefined;
    cursor?: string | undefined;
    limit?: number | undefined;
}>;
export type AdminListDataRequestsQuery = z.infer<typeof AdminListDataRequestsQuerySchema>;
/**
 * Resolving a data request.
 *
 * Only `COMPLETED` and `REJECTED` are terminal, so only those are accepted: a
 * request cannot be moved back to `REQUESTED` once an administrator has touched
 * it. A rejection must carry notes, because a refused erasure request is exactly
 * the decision a data subject is entitled to see explained.
 */
export declare const AdminResolveDataRequestSchema: z.ZodEffects<z.ZodObject<{
    status: z.ZodEnum<["COMPLETED", "REJECTED"]>;
    resolutionNotes: z.ZodOptional<z.ZodString>;
}, "strict", z.ZodTypeAny, {
    status: "REJECTED" | "COMPLETED";
    resolutionNotes?: string | undefined;
}, {
    status: "REJECTED" | "COMPLETED";
    resolutionNotes?: string | undefined;
}>, {
    status: "REJECTED" | "COMPLETED";
    resolutionNotes?: string | undefined;
}, {
    status: "REJECTED" | "COMPLETED";
    resolutionNotes?: string | undefined;
}>;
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
/** Paging plus an optional lifecycle filter for the moderation queue. */
export declare const AdminListReportsQuerySchema: z.ZodObject<{
    status: z.ZodOptional<z.ZodEnum<["OPEN", "IN_REVIEW", "DISMISSED", "ACTIONED"]>>;
    limit: z.ZodDefault<z.ZodOptional<z.ZodNumber>>;
    cursor: z.ZodOptional<z.ZodString>;
}, "strip", z.ZodTypeAny, {
    limit: number;
    status?: "OPEN" | "IN_REVIEW" | "DISMISSED" | "ACTIONED" | undefined;
    cursor?: string | undefined;
}, {
    status?: "OPEN" | "IN_REVIEW" | "DISMISSED" | "ACTIONED" | undefined;
    cursor?: string | undefined;
    limit?: number | undefined;
}>;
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
export declare const AdminReviewReportSchema: z.ZodEffects<z.ZodEffects<z.ZodObject<{
    status: z.ZodEnum<["DISMISSED", "ACTIONED"]>;
    action: z.ZodEnum<["DISMISS", "WARN", "SUSPEND", "BLOCK", "DELETE"]>;
    notes: z.ZodOptional<z.ZodString>;
}, "strict", z.ZodTypeAny, {
    status: "DISMISSED" | "ACTIONED";
    action: "DISMISS" | "WARN" | "SUSPEND" | "BLOCK" | "DELETE";
    notes?: string | undefined;
}, {
    status: "DISMISSED" | "ACTIONED";
    action: "DISMISS" | "WARN" | "SUSPEND" | "BLOCK" | "DELETE";
    notes?: string | undefined;
}>, {
    status: "DISMISSED" | "ACTIONED";
    action: "DISMISS" | "WARN" | "SUSPEND" | "BLOCK" | "DELETE";
    notes?: string | undefined;
}, {
    status: "DISMISSED" | "ACTIONED";
    action: "DISMISS" | "WARN" | "SUSPEND" | "BLOCK" | "DELETE";
    notes?: string | undefined;
}>, {
    status: "DISMISSED" | "ACTIONED";
    action: "DISMISS" | "WARN" | "SUSPEND" | "BLOCK" | "DELETE";
    notes?: string | undefined;
}, {
    status: "DISMISSED" | "ACTIONED";
    action: "DISMISS" | "WARN" | "SUSPEND" | "BLOCK" | "DELETE";
    notes?: string | undefined;
}>;
export type AdminReviewReportInput = z.infer<typeof AdminReviewReportSchema>;
export declare const AdminListPhotosQuerySchema: z.ZodObject<{
    status: z.ZodDefault<z.ZodOptional<z.ZodEnum<["PENDING_REVIEW", "APPROVED", "REJECTED"]>>>;
    limit: z.ZodDefault<z.ZodOptional<z.ZodNumber>>;
    cursor: z.ZodOptional<z.ZodString>;
}, "strip", z.ZodTypeAny, {
    status: "PENDING_REVIEW" | "APPROVED" | "REJECTED";
    limit: number;
    cursor?: string | undefined;
}, {
    status?: "PENDING_REVIEW" | "APPROVED" | "REJECTED" | undefined;
    cursor?: string | undefined;
    limit?: number | undefined;
}>;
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
export declare const AdminPhotoViewSchema: z.ZodObject<{
    id: z.ZodString;
    profile_id: z.ZodString;
    profile_name: z.ZodNullable<z.ZodString>;
    /**
     * The account behind the photo, so the queue can open the profile in full
     * instead of only naming it. Nullable like `profile_name`: a photo whose
     * profile row has gone still has to be listed. It is the account id and not
     * a contact detail, which this queue still does not carry.
     */
    profile_user_id: z.ZodNullable<z.ZodString>;
    status: z.ZodEnum<["PENDING_REVIEW", "APPROVED", "REJECTED"]>;
    photo_type: z.ZodEnum<["SINGLE", "FAMILY"]>;
    url: z.ZodString;
    uploaded_at: z.ZodString;
    reviewed_at: z.ZodNullable<z.ZodString>;
    rejection_reason: z.ZodNullable<z.ZodString>;
    reviewed_by_admin_id: z.ZodNullable<z.ZodString>;
}, "strict", z.ZodTypeAny, {
    status: "PENDING_REVIEW" | "APPROVED" | "REJECTED";
    id: string;
    url: string;
    photo_type: "SINGLE" | "FAMILY";
    profile_id: string;
    rejection_reason: string | null;
    profile_name: string | null;
    profile_user_id: string | null;
    uploaded_at: string;
    reviewed_at: string | null;
    reviewed_by_admin_id: string | null;
}, {
    status: "PENDING_REVIEW" | "APPROVED" | "REJECTED";
    id: string;
    url: string;
    photo_type: "SINGLE" | "FAMILY";
    profile_id: string;
    rejection_reason: string | null;
    profile_name: string | null;
    profile_user_id: string | null;
    uploaded_at: string;
    reviewed_at: string | null;
    reviewed_by_admin_id: string | null;
}>;
export type AdminPhotoView = z.infer<typeof AdminPhotoViewSchema>;
export declare const AdminPhotoListResponseSchema: z.ZodObject<{
    photos: z.ZodArray<z.ZodObject<{
        id: z.ZodString;
        profile_id: z.ZodString;
        profile_name: z.ZodNullable<z.ZodString>;
        /**
         * The account behind the photo, so the queue can open the profile in full
         * instead of only naming it. Nullable like `profile_name`: a photo whose
         * profile row has gone still has to be listed. It is the account id and not
         * a contact detail, which this queue still does not carry.
         */
        profile_user_id: z.ZodNullable<z.ZodString>;
        status: z.ZodEnum<["PENDING_REVIEW", "APPROVED", "REJECTED"]>;
        photo_type: z.ZodEnum<["SINGLE", "FAMILY"]>;
        url: z.ZodString;
        uploaded_at: z.ZodString;
        reviewed_at: z.ZodNullable<z.ZodString>;
        rejection_reason: z.ZodNullable<z.ZodString>;
        reviewed_by_admin_id: z.ZodNullable<z.ZodString>;
    }, "strict", z.ZodTypeAny, {
        status: "PENDING_REVIEW" | "APPROVED" | "REJECTED";
        id: string;
        url: string;
        photo_type: "SINGLE" | "FAMILY";
        profile_id: string;
        rejection_reason: string | null;
        profile_name: string | null;
        profile_user_id: string | null;
        uploaded_at: string;
        reviewed_at: string | null;
        reviewed_by_admin_id: string | null;
    }, {
        status: "PENDING_REVIEW" | "APPROVED" | "REJECTED";
        id: string;
        url: string;
        photo_type: "SINGLE" | "FAMILY";
        profile_id: string;
        rejection_reason: string | null;
        profile_name: string | null;
        profile_user_id: string | null;
        uploaded_at: string;
        reviewed_at: string | null;
        reviewed_by_admin_id: string | null;
    }>, "many">;
    nextCursor: z.ZodNullable<z.ZodString>;
    hasMore: z.ZodBoolean;
    /**
     * Whether the page this was asked for is gone, so the first page is being
     * served instead. A cursor carried in a URL outlives the row it names — an
     * approved photo leaves the pending queue — and a page that silently
     * relabels itself as the first one looks like the queue that was asked
     * for. This is what lets the console say the fallback happened.
     */
    cursorReset: z.ZodBoolean;
}, "strict", z.ZodTypeAny, {
    photos: {
        status: "PENDING_REVIEW" | "APPROVED" | "REJECTED";
        id: string;
        url: string;
        photo_type: "SINGLE" | "FAMILY";
        profile_id: string;
        rejection_reason: string | null;
        profile_name: string | null;
        profile_user_id: string | null;
        uploaded_at: string;
        reviewed_at: string | null;
        reviewed_by_admin_id: string | null;
    }[];
    nextCursor: string | null;
    hasMore: boolean;
    cursorReset: boolean;
}, {
    photos: {
        status: "PENDING_REVIEW" | "APPROVED" | "REJECTED";
        id: string;
        url: string;
        photo_type: "SINGLE" | "FAMILY";
        profile_id: string;
        rejection_reason: string | null;
        profile_name: string | null;
        profile_user_id: string | null;
        uploaded_at: string;
        reviewed_at: string | null;
        reviewed_by_admin_id: string | null;
    }[];
    nextCursor: string | null;
    hasMore: boolean;
    cursorReset: boolean;
}>;
export type AdminPhotoListResponse = z.infer<typeof AdminPhotoListResponseSchema>;
/**
 * Approving or rejecting one photo.
 *
 * `REJECT` must say why: a rejection with no reason leaves the member looking at
 * a photo that simply vanished, and section 9's rejection path exists precisely
 * so they can be told. `APPROVE` carries no reason, and any sent one is refused
 * rather than stored, so a stale form cannot attach an explanation to an approval.
 */
export declare const AdminReviewPhotoSchema: z.ZodEffects<z.ZodEffects<z.ZodObject<{
    decision: z.ZodEnum<["APPROVE", "REJECT"]>;
    rejection_reason: z.ZodOptional<z.ZodString>;
}, "strict", z.ZodTypeAny, {
    decision: "APPROVE" | "REJECT";
    rejection_reason?: string | undefined;
}, {
    decision: "APPROVE" | "REJECT";
    rejection_reason?: string | undefined;
}>, {
    decision: "APPROVE" | "REJECT";
    rejection_reason?: string | undefined;
}, {
    decision: "APPROVE" | "REJECT";
    rejection_reason?: string | undefined;
}>, {
    decision: "APPROVE" | "REJECT";
    rejection_reason?: string | undefined;
}, {
    decision: "APPROVE" | "REJECT";
    rejection_reason?: string | undefined;
}>;
export type AdminReviewPhotoInput = z.infer<typeof AdminReviewPhotoSchema>;
export declare const AdminListProfilesQuerySchema: z.ZodObject<{
    status: z.ZodDefault<z.ZodOptional<z.ZodEnum<["PENDING_REVIEW", "APPROVED", "REJECTED", "SUSPENDED"]>>>;
    /** Free text: matches the profile's name, its account's mobile, or its id. */
    q: z.ZodOptional<z.ZodString>;
    limit: z.ZodDefault<z.ZodOptional<z.ZodNumber>>;
    cursor: z.ZodOptional<z.ZodString>;
}, "strip", z.ZodTypeAny, {
    status: "PENDING_REVIEW" | "APPROVED" | "REJECTED" | "SUSPENDED";
    limit: number;
    cursor?: string | undefined;
    q?: string | undefined;
}, {
    status?: "PENDING_REVIEW" | "APPROVED" | "REJECTED" | "SUSPENDED" | undefined;
    cursor?: string | undefined;
    limit?: number | undefined;
    q?: string | undefined;
}>;
export type AdminListProfilesQuery = z.infer<typeof AdminListProfilesQuerySchema>;
/** Suspending a profile: the reason is kept, and the member is told. */
export declare const AdminSuspendProfileSchema: z.ZodObject<{
    reason: z.ZodString;
}, "strict", z.ZodTypeAny, {
    reason: string;
}, {
    reason: string;
}>;
export type AdminSuspendProfileInput = z.infer<typeof AdminSuspendProfileSchema>;
/**
 * A profile as the review queue shows it.
 *
 * This is the one admin view that carries profile content — the name, city and a
 * photo URL — because approving a profile *is* a judgement about that content; the
 * queue would be pointless otherwise. It still stops short of contact details:
 * those belong to `user:read`, not to profile review.
 */
export declare const AdminProfileViewSchema: z.ZodObject<{
    id: z.ZodString;
    user_id: z.ZodString;
    name: z.ZodString;
    city: z.ZodNullable<z.ZodString>;
    age: z.ZodNullable<z.ZodNumber>;
    status: z.ZodEnum<["DRAFT", "PENDING_REVIEW", "APPROVED", "REJECTED", "SUSPENDED", "DELETED"]>;
    photo_url: z.ZodNullable<z.ZodString>;
    submitted_at: z.ZodString;
    reviewed_at: z.ZodNullable<z.ZodString>;
    rejection_reason: z.ZodNullable<z.ZodString>;
}, "strict", z.ZodTypeAny, {
    city: string | null;
    name: string;
    status: "PENDING_REVIEW" | "DRAFT" | "APPROVED" | "REJECTED" | "SUSPENDED" | "DELETED";
    id: string;
    age: number | null;
    rejection_reason: string | null;
    reviewed_at: string | null;
    user_id: string;
    photo_url: string | null;
    submitted_at: string;
}, {
    city: string | null;
    name: string;
    status: "PENDING_REVIEW" | "DRAFT" | "APPROVED" | "REJECTED" | "SUSPENDED" | "DELETED";
    id: string;
    age: number | null;
    rejection_reason: string | null;
    reviewed_at: string | null;
    user_id: string;
    photo_url: string | null;
    submitted_at: string;
}>;
export type AdminProfileView = z.infer<typeof AdminProfileViewSchema>;
export declare const AdminProfileListResponseSchema: z.ZodObject<{
    profiles: z.ZodArray<z.ZodObject<{
        id: z.ZodString;
        user_id: z.ZodString;
        name: z.ZodString;
        city: z.ZodNullable<z.ZodString>;
        age: z.ZodNullable<z.ZodNumber>;
        status: z.ZodEnum<["DRAFT", "PENDING_REVIEW", "APPROVED", "REJECTED", "SUSPENDED", "DELETED"]>;
        photo_url: z.ZodNullable<z.ZodString>;
        submitted_at: z.ZodString;
        reviewed_at: z.ZodNullable<z.ZodString>;
        rejection_reason: z.ZodNullable<z.ZodString>;
    }, "strict", z.ZodTypeAny, {
        city: string | null;
        name: string;
        status: "PENDING_REVIEW" | "DRAFT" | "APPROVED" | "REJECTED" | "SUSPENDED" | "DELETED";
        id: string;
        age: number | null;
        rejection_reason: string | null;
        reviewed_at: string | null;
        user_id: string;
        photo_url: string | null;
        submitted_at: string;
    }, {
        city: string | null;
        name: string;
        status: "PENDING_REVIEW" | "DRAFT" | "APPROVED" | "REJECTED" | "SUSPENDED" | "DELETED";
        id: string;
        age: number | null;
        rejection_reason: string | null;
        reviewed_at: string | null;
        user_id: string;
        photo_url: string | null;
        submitted_at: string;
    }>, "many">;
    nextCursor: z.ZodNullable<z.ZodString>;
    hasMore: z.ZodBoolean;
    /** As on the photo queue: the page named is gone, so this is the first. */
    cursorReset: z.ZodBoolean;
}, "strict", z.ZodTypeAny, {
    nextCursor: string | null;
    hasMore: boolean;
    cursorReset: boolean;
    profiles: {
        city: string | null;
        name: string;
        status: "PENDING_REVIEW" | "DRAFT" | "APPROVED" | "REJECTED" | "SUSPENDED" | "DELETED";
        id: string;
        age: number | null;
        rejection_reason: string | null;
        reviewed_at: string | null;
        user_id: string;
        photo_url: string | null;
        submitted_at: string;
    }[];
}, {
    nextCursor: string | null;
    hasMore: boolean;
    cursorReset: boolean;
    profiles: {
        city: string | null;
        name: string;
        status: "PENDING_REVIEW" | "DRAFT" | "APPROVED" | "REJECTED" | "SUSPENDED" | "DELETED";
        id: string;
        age: number | null;
        rejection_reason: string | null;
        reviewed_at: string | null;
        user_id: string;
        photo_url: string | null;
        submitted_at: string;
    }[];
}>;
export type AdminProfileListResponse = z.infer<typeof AdminProfileListResponseSchema>;
/**
 * One photo in the profile's read-only strip.
 *
 * `url` is a short-lived presigned GET, like the photo queue's, because the
 * console holds no storage credentials and the bucket is not public. The status
 * is shown so a photograph that is missing from discovery can be explained, not
 * so it can be decided here — approving or rejecting one is section 9's queue.
 */
export declare const AdminProfilePhotoSchema: z.ZodObject<{
    id: z.ZodString;
    url: z.ZodString;
    status: z.ZodEnum<["PENDING_REVIEW", "APPROVED", "REJECTED"]>;
    photo_type: z.ZodEnum<["SINGLE", "FAMILY"]>;
    is_primary: z.ZodBoolean;
    uploaded_at: z.ZodString;
    rejection_reason: z.ZodNullable<z.ZodString>;
}, "strict", z.ZodTypeAny, {
    status: "PENDING_REVIEW" | "APPROVED" | "REJECTED";
    id: string;
    url: string;
    is_primary: boolean;
    photo_type: "SINGLE" | "FAMILY";
    rejection_reason: string | null;
    uploaded_at: string;
}, {
    status: "PENDING_REVIEW" | "APPROVED" | "REJECTED";
    id: string;
    url: string;
    is_primary: boolean;
    photo_type: "SINGLE" | "FAMILY";
    rejection_reason: string | null;
    uploaded_at: string;
}>;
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
export declare const AdminProfileDetailSchema: z.ZodObject<{
    id: z.ZodString;
    user_id: z.ZodString;
    status: z.ZodEnum<["DRAFT", "PENDING_REVIEW", "APPROVED", "REJECTED", "SUSPENDED", "DELETED"]>;
    visibility: z.ZodEnum<["ACTIVE", "PAUSED", "HIDDEN"]>;
    photos: z.ZodArray<z.ZodObject<{
        id: z.ZodString;
        url: z.ZodString;
        status: z.ZodEnum<["PENDING_REVIEW", "APPROVED", "REJECTED"]>;
        photo_type: z.ZodEnum<["SINGLE", "FAMILY"]>;
        is_primary: z.ZodBoolean;
        uploaded_at: z.ZodString;
        rejection_reason: z.ZodNullable<z.ZodString>;
    }, "strict", z.ZodTypeAny, {
        status: "PENDING_REVIEW" | "APPROVED" | "REJECTED";
        id: string;
        url: string;
        is_primary: boolean;
        photo_type: "SINGLE" | "FAMILY";
        rejection_reason: string | null;
        uploaded_at: string;
    }, {
        status: "PENDING_REVIEW" | "APPROVED" | "REJECTED";
        id: string;
        url: string;
        is_primary: boolean;
        photo_type: "SINGLE" | "FAMILY";
        rejection_reason: string | null;
        uploaded_at: string;
    }>, "many">;
    first_name: z.ZodString;
    last_name: z.ZodNullable<z.ZodString>;
    gender: z.ZodEnum<["MALE", "FEMALE", "OTHER", "PREFER_NOT_TO_SAY"]>;
    date_of_birth: z.ZodString;
    time_of_birth: z.ZodNullable<z.ZodString>;
    place_of_birth: z.ZodNullable<z.ZodString>;
    height_cm: z.ZodNullable<z.ZodNumber>;
    weight_kg: z.ZodNullable<z.ZodNumber>;
    marital_status: z.ZodNullable<z.ZodString>;
    physical_status: z.ZodNullable<z.ZodString>;
    religion: z.ZodNullable<z.ZodString>;
    sub_caste: z.ZodNullable<z.ZodString>;
    community: z.ZodNullable<z.ZodString>;
    mother_tongue: z.ZodNullable<z.ZodString>;
    languages_known: z.ZodArray<z.ZodString, "many">;
    swagotra: z.ZodNullable<z.ZodString>;
    maternal_gothra: z.ZodNullable<z.ZodString>;
    rashi: z.ZodNullable<z.ZodString>;
    nakshatra: z.ZodNullable<z.ZodString>;
    gan: z.ZodNullable<z.ZodString>;
    manglik_status: z.ZodNullable<z.ZodString>;
    education: z.ZodNullable<z.ZodString>;
    profession: z.ZodNullable<z.ZodString>;
    employed_in: z.ZodNullable<z.ZodString>;
    company: z.ZodNullable<z.ZodString>;
    annual_income: z.ZodNullable<z.ZodString>;
    work_location: z.ZodNullable<z.ZodString>;
    fathers_occupation: z.ZodNullable<z.ZodString>;
    mothers_occupation: z.ZodNullable<z.ZodString>;
    siblings: z.ZodNullable<z.ZodString>;
    family_location: z.ZodNullable<z.ZodString>;
    family_description: z.ZodNullable<z.ZodString>;
    family_value: z.ZodNullable<z.ZodString>;
    family_type: z.ZodNullable<z.ZodString>;
    family_status: z.ZodNullable<z.ZodString>;
    native_place: z.ZodNullable<z.ZodString>;
    brothers_count: z.ZodNullable<z.ZodNumber>;
    brothers_married_count: z.ZodNullable<z.ZodNumber>;
    sisters_count: z.ZodNullable<z.ZodNumber>;
    sisters_married_count: z.ZodNullable<z.ZodNumber>;
    food_preference: z.ZodNullable<z.ZodString>;
    smoking: z.ZodNullable<z.ZodString>;
    drinking: z.ZodNullable<z.ZodString>;
    about_me: z.ZodNullable<z.ZodString>;
    hobbies: z.ZodArray<z.ZodString, "many">;
    favourite_music: z.ZodArray<z.ZodString, "many">;
    sports: z.ZodArray<z.ZodString, "many">;
    favourite_food: z.ZodArray<z.ZodString, "many">;
    country: z.ZodNullable<z.ZodString>;
    state: z.ZodNullable<z.ZodString>;
    district: z.ZodNullable<z.ZodString>;
    city: z.ZodNullable<z.ZodString>;
    submitted_at: z.ZodString;
    approved_at: z.ZodNullable<z.ZodString>;
    rejected_at: z.ZodNullable<z.ZodString>;
    rejection_reason: z.ZodNullable<z.ZodString>;
    updated_at: z.ZodString;
}, "strict", z.ZodTypeAny, {
    first_name: string;
    last_name: string | null;
    gender: "MALE" | "FEMALE" | "OTHER" | "PREFER_NOT_TO_SAY";
    date_of_birth: string;
    time_of_birth: string | null;
    place_of_birth: string | null;
    height_cm: number | null;
    marital_status: string | null;
    religion: string | null;
    community: string | null;
    mother_tongue: string | null;
    swagotra: string | null;
    maternal_gothra: string | null;
    rashi: string | null;
    nakshatra: string | null;
    gan: string | null;
    manglik_status: string | null;
    education: string | null;
    profession: string | null;
    company: string | null;
    annual_income: string | null;
    work_location: string | null;
    fathers_occupation: string | null;
    mothers_occupation: string | null;
    siblings: string | null;
    family_location: string | null;
    family_description: string | null;
    food_preference: string | null;
    smoking: string | null;
    drinking: string | null;
    about_me: string | null;
    country: string | null;
    state: string | null;
    city: string | null;
    status: "PENDING_REVIEW" | "DRAFT" | "APPROVED" | "REJECTED" | "SUSPENDED" | "DELETED";
    id: string;
    photos: {
        status: "PENDING_REVIEW" | "APPROVED" | "REJECTED";
        id: string;
        url: string;
        is_primary: boolean;
        photo_type: "SINGLE" | "FAMILY";
        rejection_reason: string | null;
        uploaded_at: string;
    }[];
    sub_caste: string | null;
    district: string | null;
    employed_in: string | null;
    weight_kg: number | null;
    physical_status: string | null;
    languages_known: string[];
    hobbies: string[];
    favourite_music: string[];
    sports: string[];
    favourite_food: string[];
    family_value: string | null;
    family_type: string | null;
    family_status: string | null;
    native_place: string | null;
    brothers_count: number | null;
    brothers_married_count: number | null;
    sisters_count: number | null;
    sisters_married_count: number | null;
    rejection_reason: string | null;
    visibility: "ACTIVE" | "PAUSED" | "HIDDEN";
    updated_at: string;
    user_id: string;
    submitted_at: string;
    approved_at: string | null;
    rejected_at: string | null;
}, {
    first_name: string;
    last_name: string | null;
    gender: "MALE" | "FEMALE" | "OTHER" | "PREFER_NOT_TO_SAY";
    date_of_birth: string;
    time_of_birth: string | null;
    place_of_birth: string | null;
    height_cm: number | null;
    marital_status: string | null;
    religion: string | null;
    community: string | null;
    mother_tongue: string | null;
    swagotra: string | null;
    maternal_gothra: string | null;
    rashi: string | null;
    nakshatra: string | null;
    gan: string | null;
    manglik_status: string | null;
    education: string | null;
    profession: string | null;
    company: string | null;
    annual_income: string | null;
    work_location: string | null;
    fathers_occupation: string | null;
    mothers_occupation: string | null;
    siblings: string | null;
    family_location: string | null;
    family_description: string | null;
    food_preference: string | null;
    smoking: string | null;
    drinking: string | null;
    about_me: string | null;
    country: string | null;
    state: string | null;
    city: string | null;
    status: "PENDING_REVIEW" | "DRAFT" | "APPROVED" | "REJECTED" | "SUSPENDED" | "DELETED";
    id: string;
    photos: {
        status: "PENDING_REVIEW" | "APPROVED" | "REJECTED";
        id: string;
        url: string;
        is_primary: boolean;
        photo_type: "SINGLE" | "FAMILY";
        rejection_reason: string | null;
        uploaded_at: string;
    }[];
    sub_caste: string | null;
    district: string | null;
    employed_in: string | null;
    weight_kg: number | null;
    physical_status: string | null;
    languages_known: string[];
    hobbies: string[];
    favourite_music: string[];
    sports: string[];
    favourite_food: string[];
    family_value: string | null;
    family_type: string | null;
    family_status: string | null;
    native_place: string | null;
    brothers_count: number | null;
    brothers_married_count: number | null;
    sisters_count: number | null;
    sisters_married_count: number | null;
    rejection_reason: string | null;
    visibility: "ACTIVE" | "PAUSED" | "HIDDEN";
    updated_at: string;
    user_id: string;
    submitted_at: string;
    approved_at: string | null;
    rejected_at: string | null;
}>;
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
export declare const AdminProfileUpdateSchema: z.ZodObject<{
    reason: z.ZodString;
    first_name: z.ZodOptional<z.ZodString>;
    last_name: z.ZodOptional<z.ZodNullable<z.ZodString>>;
    date_of_birth: z.ZodOptional<z.ZodString>;
    height_cm: z.ZodOptional<z.ZodNullable<z.ZodNumber>>;
    weight_kg: z.ZodOptional<z.ZodNullable<z.ZodNumber>>;
    marital_status: z.ZodOptional<z.ZodNullable<z.ZodEnum<["NEVER_MARRIED", "DIVORCED", "WIDOWED", "AWAITING_DIVORCE", "ANNULLED"]>>>;
    physical_status: z.ZodOptional<z.ZodNullable<z.ZodEnum<["NORMAL", "PHYSICALLY_CHALLENGED"]>>>;
    religion: z.ZodOptional<z.ZodNullable<z.ZodString>>;
    sub_caste: z.ZodOptional<z.ZodNullable<z.ZodString>>;
    mother_tongue: z.ZodOptional<z.ZodNullable<z.ZodString>>;
    languages_known: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
    swagotra: z.ZodOptional<z.ZodNullable<z.ZodString>>;
    maternal_gothra: z.ZodOptional<z.ZodNullable<z.ZodString>>;
    rashi: z.ZodOptional<z.ZodNullable<z.ZodString>>;
    nakshatra: z.ZodOptional<z.ZodNullable<z.ZodString>>;
    gan: z.ZodOptional<z.ZodNullable<z.ZodString>>;
    manglik_status: z.ZodOptional<z.ZodNullable<z.ZodEnum<["YES", "NO", "DONT_KNOW"]>>>;
    employed_in: z.ZodOptional<z.ZodNullable<z.ZodEnum<["Government", "Private", "Business", "Self-employed", "Not working"]>>>;
    company: z.ZodOptional<z.ZodNullable<z.ZodString>>;
    annual_income: z.ZodOptional<z.ZodNullable<z.ZodString>>;
    work_location: z.ZodOptional<z.ZodNullable<z.ZodString>>;
    fathers_occupation: z.ZodOptional<z.ZodNullable<z.ZodString>>;
    mothers_occupation: z.ZodOptional<z.ZodNullable<z.ZodString>>;
    siblings: z.ZodOptional<z.ZodNullable<z.ZodString>>;
    family_location: z.ZodOptional<z.ZodNullable<z.ZodString>>;
    family_description: z.ZodOptional<z.ZodNullable<z.ZodString>>;
    family_value: z.ZodOptional<z.ZodNullable<z.ZodEnum<["ORTHODOX", "TRADITIONAL", "MODERATE", "LIBERAL"]>>>;
    family_type: z.ZodOptional<z.ZodNullable<z.ZodEnum<["JOINT", "NUCLEAR"]>>>;
    family_status: z.ZodOptional<z.ZodNullable<z.ZodEnum<["MIDDLE_CLASS", "UPPER_MIDDLE_CLASS", "RICH_AFFLUENT"]>>>;
    native_place: z.ZodOptional<z.ZodNullable<z.ZodString>>;
    brothers_count: z.ZodOptional<z.ZodNullable<z.ZodNumber>>;
    brothers_married_count: z.ZodOptional<z.ZodNullable<z.ZodNumber>>;
    sisters_count: z.ZodOptional<z.ZodNullable<z.ZodNumber>>;
    sisters_married_count: z.ZodOptional<z.ZodNullable<z.ZodNumber>>;
    food_preference: z.ZodOptional<z.ZodNullable<z.ZodEnum<["Vegetarian", "Non-vegetarian", "Eggetarian", "Vegan"]>>>;
    smoking: z.ZodOptional<z.ZodNullable<z.ZodEnum<["Non-smoker", "Light smoker", "Social smoker", "Regular smoker"]>>>;
    drinking: z.ZodOptional<z.ZodNullable<z.ZodEnum<["Non-drinker", "Light drinker", "Social drinker", "Regular drinker"]>>>;
    about_me: z.ZodOptional<z.ZodNullable<z.ZodString>>;
    hobbies: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
    favourite_music: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
    sports: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
    favourite_food: z.ZodOptional<z.ZodArray<z.ZodString, "many">>;
    country: z.ZodOptional<z.ZodNullable<z.ZodEffects<z.ZodString, string, string>>>;
    state: z.ZodOptional<z.ZodNullable<z.ZodString>>;
    district: z.ZodOptional<z.ZodNullable<z.ZodString>>;
    city: z.ZodOptional<z.ZodNullable<z.ZodString>>;
}, "strict", z.ZodTypeAny, {
    reason: string;
    first_name?: string | undefined;
    last_name?: string | null | undefined;
    date_of_birth?: string | undefined;
    height_cm?: number | null | undefined;
    marital_status?: "NEVER_MARRIED" | "DIVORCED" | "WIDOWED" | "AWAITING_DIVORCE" | "ANNULLED" | null | undefined;
    religion?: string | null | undefined;
    mother_tongue?: string | null | undefined;
    swagotra?: string | null | undefined;
    maternal_gothra?: string | null | undefined;
    rashi?: string | null | undefined;
    nakshatra?: string | null | undefined;
    gan?: string | null | undefined;
    manglik_status?: "YES" | "NO" | "DONT_KNOW" | null | undefined;
    company?: string | null | undefined;
    annual_income?: string | null | undefined;
    work_location?: string | null | undefined;
    fathers_occupation?: string | null | undefined;
    mothers_occupation?: string | null | undefined;
    siblings?: string | null | undefined;
    family_location?: string | null | undefined;
    family_description?: string | null | undefined;
    food_preference?: "Vegetarian" | "Non-vegetarian" | "Eggetarian" | "Vegan" | null | undefined;
    smoking?: "Non-smoker" | "Light smoker" | "Social smoker" | "Regular smoker" | null | undefined;
    drinking?: "Non-drinker" | "Light drinker" | "Social drinker" | "Regular drinker" | null | undefined;
    about_me?: string | null | undefined;
    country?: string | null | undefined;
    state?: string | null | undefined;
    city?: string | null | undefined;
    sub_caste?: string | null | undefined;
    district?: string | null | undefined;
    employed_in?: "Government" | "Private" | "Business" | "Self-employed" | "Not working" | null | undefined;
    weight_kg?: number | null | undefined;
    physical_status?: "NORMAL" | "PHYSICALLY_CHALLENGED" | null | undefined;
    languages_known?: string[] | undefined;
    hobbies?: string[] | undefined;
    favourite_music?: string[] | undefined;
    sports?: string[] | undefined;
    favourite_food?: string[] | undefined;
    family_value?: "ORTHODOX" | "TRADITIONAL" | "MODERATE" | "LIBERAL" | null | undefined;
    family_type?: "JOINT" | "NUCLEAR" | null | undefined;
    family_status?: "MIDDLE_CLASS" | "UPPER_MIDDLE_CLASS" | "RICH_AFFLUENT" | null | undefined;
    native_place?: string | null | undefined;
    brothers_count?: number | null | undefined;
    brothers_married_count?: number | null | undefined;
    sisters_count?: number | null | undefined;
    sisters_married_count?: number | null | undefined;
}, {
    reason: string;
    first_name?: string | undefined;
    last_name?: string | null | undefined;
    date_of_birth?: string | undefined;
    height_cm?: number | null | undefined;
    marital_status?: "NEVER_MARRIED" | "DIVORCED" | "WIDOWED" | "AWAITING_DIVORCE" | "ANNULLED" | null | undefined;
    religion?: string | null | undefined;
    mother_tongue?: string | null | undefined;
    swagotra?: string | null | undefined;
    maternal_gothra?: string | null | undefined;
    rashi?: string | null | undefined;
    nakshatra?: string | null | undefined;
    gan?: string | null | undefined;
    manglik_status?: "YES" | "NO" | "DONT_KNOW" | null | undefined;
    company?: string | null | undefined;
    annual_income?: string | null | undefined;
    work_location?: string | null | undefined;
    fathers_occupation?: string | null | undefined;
    mothers_occupation?: string | null | undefined;
    siblings?: string | null | undefined;
    family_location?: string | null | undefined;
    family_description?: string | null | undefined;
    food_preference?: "Vegetarian" | "Non-vegetarian" | "Eggetarian" | "Vegan" | null | undefined;
    smoking?: "Non-smoker" | "Light smoker" | "Social smoker" | "Regular smoker" | null | undefined;
    drinking?: "Non-drinker" | "Light drinker" | "Social drinker" | "Regular drinker" | null | undefined;
    about_me?: string | null | undefined;
    country?: string | null | undefined;
    state?: string | null | undefined;
    city?: string | null | undefined;
    sub_caste?: string | null | undefined;
    district?: string | null | undefined;
    employed_in?: "Government" | "Private" | "Business" | "Self-employed" | "Not working" | null | undefined;
    weight_kg?: number | null | undefined;
    physical_status?: "NORMAL" | "PHYSICALLY_CHALLENGED" | null | undefined;
    languages_known?: string[] | undefined;
    hobbies?: string[] | undefined;
    favourite_music?: string[] | undefined;
    sports?: string[] | undefined;
    favourite_food?: string[] | undefined;
    family_value?: "ORTHODOX" | "TRADITIONAL" | "MODERATE" | "LIBERAL" | null | undefined;
    family_type?: "JOINT" | "NUCLEAR" | null | undefined;
    family_status?: "MIDDLE_CLASS" | "UPPER_MIDDLE_CLASS" | "RICH_AFFLUENT" | null | undefined;
    native_place?: string | null | undefined;
    brothers_count?: number | null | undefined;
    brothers_married_count?: number | null | undefined;
    sisters_count?: number | null | undefined;
    sisters_married_count?: number | null | undefined;
}>;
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
export declare const AdminRejectProfileSchema: z.ZodObject<{
    rejection_reason: z.ZodString;
}, "strict", z.ZodTypeAny, {
    rejection_reason: string;
}, {
    rejection_reason: string;
}>;
export type AdminRejectProfileInput = z.infer<typeof AdminRejectProfileSchema>;
/**
 * One value as the console shows it, retired ones included.
 *
 * `is_active` is part of the view because retiring is the only way a value is
 * ever removed: the row stays for the profiles that already point at it, and an
 * administrator has to be able to see it again to restore it.
 */
export declare const AdminMasterListValueViewSchema: z.ZodObject<{
    id: z.ZodString;
    value: z.ZodString;
    group: z.ZodNullable<z.ZodString>;
    is_active: z.ZodBoolean;
    sort_order: z.ZodNumber;
}, "strict", z.ZodTypeAny, {
    value: string;
    id: string;
    sort_order: number;
    group: string | null;
    is_active: boolean;
}, {
    value: string;
    id: string;
    sort_order: number;
    group: string | null;
    is_active: boolean;
}>;
export type AdminMasterListValueView = z.infer<typeof AdminMasterListValueViewSchema>;
export declare const AdminMasterListViewSchema: z.ZodObject<{
    key: z.ZodEnum<["RELIGION", "MOTHER_TONGUE", "EDUCATION", "PROFESSION", "CASTE", "COMMUNITY", "STATE", "DISTRICT"]>;
    label: z.ZodString;
    is_active: z.ZodBoolean;
    values: z.ZodArray<z.ZodObject<{
        id: z.ZodString;
        value: z.ZodString;
        group: z.ZodNullable<z.ZodString>;
        is_active: z.ZodBoolean;
        sort_order: z.ZodNumber;
    }, "strict", z.ZodTypeAny, {
        value: string;
        id: string;
        sort_order: number;
        group: string | null;
        is_active: boolean;
    }, {
        value: string;
        id: string;
        sort_order: number;
        group: string | null;
        is_active: boolean;
    }>, "many">;
}, "strict", z.ZodTypeAny, {
    values: {
        value: string;
        id: string;
        sort_order: number;
        group: string | null;
        is_active: boolean;
    }[];
    label: string;
    key: "RELIGION" | "MOTHER_TONGUE" | "EDUCATION" | "PROFESSION" | "CASTE" | "COMMUNITY" | "STATE" | "DISTRICT";
    is_active: boolean;
}, {
    values: {
        value: string;
        id: string;
        sort_order: number;
        group: string | null;
        is_active: boolean;
    }[];
    label: string;
    key: "RELIGION" | "MOTHER_TONGUE" | "EDUCATION" | "PROFESSION" | "CASTE" | "COMMUNITY" | "STATE" | "DISTRICT";
    is_active: boolean;
}>;
export type AdminMasterListView = z.infer<typeof AdminMasterListViewSchema>;
export declare const AdminMasterListsResponseSchema: z.ZodObject<{
    lists: z.ZodArray<z.ZodObject<{
        key: z.ZodEnum<["RELIGION", "MOTHER_TONGUE", "EDUCATION", "PROFESSION", "CASTE", "COMMUNITY", "STATE", "DISTRICT"]>;
        label: z.ZodString;
        is_active: z.ZodBoolean;
        values: z.ZodArray<z.ZodObject<{
            id: z.ZodString;
            value: z.ZodString;
            group: z.ZodNullable<z.ZodString>;
            is_active: z.ZodBoolean;
            sort_order: z.ZodNumber;
        }, "strict", z.ZodTypeAny, {
            value: string;
            id: string;
            sort_order: number;
            group: string | null;
            is_active: boolean;
        }, {
            value: string;
            id: string;
            sort_order: number;
            group: string | null;
            is_active: boolean;
        }>, "many">;
    }, "strict", z.ZodTypeAny, {
        values: {
            value: string;
            id: string;
            sort_order: number;
            group: string | null;
            is_active: boolean;
        }[];
        label: string;
        key: "RELIGION" | "MOTHER_TONGUE" | "EDUCATION" | "PROFESSION" | "CASTE" | "COMMUNITY" | "STATE" | "DISTRICT";
        is_active: boolean;
    }, {
        values: {
            value: string;
            id: string;
            sort_order: number;
            group: string | null;
            is_active: boolean;
        }[];
        label: string;
        key: "RELIGION" | "MOTHER_TONGUE" | "EDUCATION" | "PROFESSION" | "CASTE" | "COMMUNITY" | "STATE" | "DISTRICT";
        is_active: boolean;
    }>, "many">;
}, "strict", z.ZodTypeAny, {
    lists: {
        values: {
            value: string;
            id: string;
            sort_order: number;
            group: string | null;
            is_active: boolean;
        }[];
        label: string;
        key: "RELIGION" | "MOTHER_TONGUE" | "EDUCATION" | "PROFESSION" | "CASTE" | "COMMUNITY" | "STATE" | "DISTRICT";
        is_active: boolean;
    }[];
}, {
    lists: {
        values: {
            value: string;
            id: string;
            sort_order: number;
            group: string | null;
            is_active: boolean;
        }[];
        label: string;
        key: "RELIGION" | "MOTHER_TONGUE" | "EDUCATION" | "PROFESSION" | "CASTE" | "COMMUNITY" | "STATE" | "DISTRICT";
        is_active: boolean;
    }[];
}>;
export type AdminMasterListsResponse = z.infer<typeof AdminMasterListsResponseSchema>;
/**
 * The length limit on a value or a section label.
 *
 * Generous compared with what the client's lists actually contain (the longest
 * occupation is well under half of it) but short enough that a pasted paragraph
 * is refused rather than rendered into a picker.
 */
export declare const MASTER_LIST_VALUE_MAX_LENGTH = 80;
/**
 * Adding a value.
 *
 * `group` is optional here and decided by the service against the list itself:
 * a list that has sections requires one, a flat list refuses one, and the
 * sub-caste list only accepts a religion. Encoding those rules in the schema
 * would mean duplicating the list data into the contract.
 */
export declare const AdminCreateMasterListValueSchema: z.ZodObject<{
    value: z.ZodString;
    group: z.ZodOptional<z.ZodString>;
}, "strict", z.ZodTypeAny, {
    value: string;
    group?: string | undefined;
}, {
    value: string;
    group?: string | undefined;
}>;
export type AdminCreateMasterListValueInput = z.infer<typeof AdminCreateMasterListValueSchema>;
/**
 * Renaming a value, or retiring/restoring it.
 *
 * Renaming is what fixes a client spelling ("Orissa" to "Odisha"): profiles
 * reference the row by id, so the new label is what every member sees without a
 * data migration. A group is deliberately not editable — moving a sub-caste to
 * another religion is a different fact, not a correction.
 */
export declare const AdminUpdateMasterListValueSchema: z.ZodEffects<z.ZodObject<{
    value: z.ZodOptional<z.ZodString>;
    is_active: z.ZodOptional<z.ZodBoolean>;
}, "strict", z.ZodTypeAny, {
    value?: string | undefined;
    is_active?: boolean | undefined;
}, {
    value?: string | undefined;
    is_active?: boolean | undefined;
}>, {
    value?: string | undefined;
    is_active?: boolean | undefined;
}, {
    value?: string | undefined;
    is_active?: boolean | undefined;
}>;
export type AdminUpdateMasterListValueInput = z.infer<typeof AdminUpdateMasterListValueSchema>;
//# sourceMappingURL=admin.d.ts.map