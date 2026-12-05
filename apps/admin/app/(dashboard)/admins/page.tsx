import { cookies } from 'next/headers';
import type { AdminRoleView } from '@matrimony/shared';
import { adminFetch } from '@/lib/api';
import type { AdminAdminList } from '@/lib/admin-types';
import { describeError, isSessionExpired, ApiError } from '@/lib/errors';
import { formatDateTime } from '@/lib/format';
import { readAdminClaims } from '@/lib/jwt';
import { readParam } from '@/lib/query';
import { ACCESS_COOKIE } from '@/lib/session';
import { CursorResetNotice } from '../cursor-reset-notice';
import { Pager } from '../pager';
import { AdminActions } from './admin-actions';
import { CreateAdminForm } from './create-admin-form';

export const dynamic = 'force-dynamic';

export const metadata = { title: 'Administrators - Networth Matrimony Admin' };

/**
 * The administrator and role catalogue (section 24 / 33), and the only screen
 * that can add one.
 *
 * Both reads require `admin:manage`, so an operator without it sees an
 * explanatory message rather than an empty page that looks broken. The role
 * cards show the permissions each role grants as the API reports them, which is
 * the actual grant set, not the code catalogue.
 *
 * The forms are rendered only once the role catalogue has loaded: adding an
 * administrator means choosing roles, and a role picker built from a failed
 * request would offer nothing or, worse, the wrong set.
 */
export default async function AdminsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const cursor = readParam(await searchParams, 'cursor');
  const claims = readAdminClaims((await cookies()).get(ACCESS_COOKIE)?.value);
  const selfId = claims?.sub ?? null;

  let admins: AdminAdminList | null = null;
  let roles: AdminRoleView[] | null = null;
  let error: string | null = null;

  try {
    admins = await adminFetch<AdminAdminList>(
      cursor === undefined ? '/admin/admins' : `/admin/admins?cursor=${encodeURIComponent(cursor)}`,
    );
    roles = await adminFetch<AdminRoleView[]>('/admin/roles');
  } catch (caught) {
    if (caught instanceof ApiError && caught.status === 403) {
      error = 'You do not hold admin:manage, so the administrator list is not available to you.';
    } else if (isSessionExpired(caught)) {
      error = 'Your session has expired. Sign in again.';
    } else {
      error = describeError(caught);
    }
  }

  return (
    <>
      <h1>Administrators</h1>
      <p className="lede">
        Administrator accounts, their roles, and each role&rsquo;s permissions.
      </p>

      {error !== null ? <div className="error">{error}</div> : null}

      {admins !== null ? (
        <div className="card">
          <CursorResetNotice reset={admins.cursorReset} />
          <h2>Accounts</h2>
          {admins.admins.length === 0 ? (
            <p className="notice">No administrators.</p>
          ) : (
            <table>
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Roles</th>
                  <th>MFA</th>
                  <th>Sign-in number</th>
                  <th>Last sign-in</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {admins.admins.map((admin) => (
                  <tr key={admin.id}>
                    <td>
                      <div>{admin.name}</div>
                      <div className="mono" style={{ color: 'var(--muted)' }}>
                        {admin.email}
                      </div>
                    </td>
                    <td>{admin.roles.join(', ') || '-'}</td>
                    <td>
                      <span className={admin.mfaEnabled ? 'badge badge-ok' : 'badge badge-open'}>
                        {admin.mfaEnabled ? 'Enrolled' : 'Not enrolled'}
                      </span>
                    </td>
                    <td>{admin.phone === null ? '-' : admin.phone}</td>
                    <td>{formatDateTime(admin.lastLoginAt)}</td>
                    <td>
                      <AdminActions admin={admin} roles={roles ?? []} selfId={selfId} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <Pager path="/admins" nextCursor={admins.nextCursor} cursor={cursor} />
        </div>
      ) : null}

      {roles !== null ? <CreateAdminForm roles={roles} /> : null}

      {roles !== null ? (
        <div className="card">
          <h2>Roles</h2>
          {roles.map((role) => (
            <div key={role.id} style={{ marginBottom: 14 }}>
              <div>
                <strong>{role.name}</strong> <span className="mono">({role.slug})</span>
              </div>
              {role.description !== null ? <p className="notice">{role.description}</p> : null}
              <p className="notice">
                {role.permissions.length > 0
                  ? role.permissions.map((permission) => permission.key).join(', ')
                  : 'No permissions'}
              </p>
            </div>
          ))}
        </div>
      ) : null}
    </>
  );
}
