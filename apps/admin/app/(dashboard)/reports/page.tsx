import Link from 'next/link';
import { REPORT_STATUSES, type ReportStatus } from '@matrimony/shared';
import { REPORT_STATUS_LABELS } from '@/lib/reports';
import { adminFetch } from '@/lib/api';
import type { AdminReportList } from '@/lib/admin-types';
import { describeError } from '@/lib/errors';
import { formatDateTime } from '@/lib/format';
import { inDepthProfileHref } from '@/lib/profile-source';
import { readParam } from '@/lib/query';
import { CursorResetNotice } from '../cursor-reset-notice';
import { Pager } from '../pager';
import { StatusBadge } from './status-badge';

/**
 * The moderation queue (section 30).
 *
 * `force-dynamic` is deliberate: the queue must reflect a report another
 * administrator resolved a moment ago, and it must never be prerendered at
 * build time - where there is no session, and therefore nothing to show.
 *
 * A report about a profile links to that profile in full, because acting on one
 * is a judgement about the profile: "this member's account is fake" cannot be
 * answered from a reason code and an account id. A report names the account, and
 * the members list is searched by mobile number, so this is the way in. The link
 * names this queue, its filter and the page of it, so the profile's back link
 * returns here, on the page being worked through.
 */
export const dynamic = 'force-dynamic';

export const metadata = { title: 'Moderation queue - Networth Matrimony Admin' };

function asStatus(value: string | undefined): ReportStatus | undefined {
  return value !== undefined && (REPORT_STATUSES as readonly string[]).includes(value)
    ? (value as ReportStatus)
    : undefined;
}

export default async function ReportsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const status = asStatus(readParam(params, 'status'));
  const cursor = readParam(params, 'cursor');

  const query = new URLSearchParams();
  if (status !== undefined) {
    query.set('status', status);
  }
  if (cursor !== undefined) {
    query.set('cursor', cursor);
  }
  const suffix = query.toString();

  let list: AdminReportList | null = null;
  let error: string | null = null;
  try {
    list = await adminFetch<AdminReportList>(
      suffix.length > 0 ? `/admin/reports?${suffix}` : '/admin/reports',
    );
  } catch (caught) {
    error = describeError(caught);
  }

  const filters: Array<{ value: ReportStatus | null; label: string }> = [
    { value: null, label: 'All' },
    ...REPORT_STATUSES.map((value) => ({ value, label: REPORT_STATUS_LABELS[value] })),
  ];

  return (
    <>
      <h1>Moderation queue</h1>
      <p className="lede">
        Reports filed by members, newest first. Resolving a report removes it from the open queue.
      </p>

      <div className="filters">
        {filters.map((filter) => {
          const active = filter.value === status || (filter.value === null && status === undefined);
          const href = filter.value === null ? '/reports' : `/reports?status=${filter.value}`;
          return (
            <Link key={filter.label} href={href} className={active ? 'chip active' : 'chip'}>
              {filter.label}
            </Link>
          );
        })}
      </div>

      {error !== null ? <div className="error">{error}</div> : null}

      {list !== null ? (
        <div className="card">
          <CursorResetNotice reset={list.cursorReset} />
          {list.reports.length === 0 ? (
            <p className="notice">No reports match this filter.</p>
          ) : (
            <table>
              <thead>
                <tr>
                  <th>Reason</th>
                  <th>Status</th>
                  <th>Reported account</th>
                  <th>Filed</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {list.reports.map((report) => (
                  <tr key={report.id}>
                    <td>
                      <div className="mono">{report.reason_code}</div>
                      <div className="mono" style={{ color: 'var(--muted)' }}>
                        {report.id}
                      </div>
                    </td>
                    <td>
                      <StatusBadge status={report.status} />
                    </td>
                    <td>
                      <div className="mono">
                        {report.reported_user_id ?? report.reported_profile_id ?? '-'}
                      </div>
                      {report.reported_user_id !== null ? (
                        <Link
                          href={inDepthProfileHref(
                            'reports',
                            report.reported_user_id,
                            status,
                            cursor,
                          )}
                          className="btn-link"
                        >
                          View the full profile
                        </Link>
                      ) : null}
                    </td>
                    <td>{formatDateTime(report.created_at)}</td>
                    <td>
                      <Link href={`/reports/${report.id}`}>Open</Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <Pager
            path="/reports"
            nextCursor={list.nextCursor}
            cursor={cursor}
            filters={{ status }}
          />
        </div>
      ) : null}
    </>
  );
}
