import Link from 'next/link';
import { adminFetch } from '@/lib/api';
import type { AdminProfileList } from '@/lib/admin-types';
import { describeError } from '@/lib/errors';
import { formatDateTime } from '@/lib/format';
import {
  PROFILE_REVIEW_STATUSES,
  PROFILE_STATUS_LABELS,
  type ProfileReviewStatus,
} from '@/lib/profile-review';
import { inDepthProfileHref } from '@/lib/profile-source';
import { readParam } from '@/lib/query';
import { CursorResetNotice } from '../cursor-reset-notice';
import { Pager } from '../pager';
import { ProfileReviewControls } from './review-controls';
import { ReasonActionButton } from './reason-action-button';

/**
 * The profile review queue (section 26).
 *
 * A member can edit their profile and submit it as often as they like, but
 * nothing they write is discoverable until it is approved here. This page is
 * therefore the gate on the member half of the product, not a report about it.
 *
 * The photo is a signed URL that expires in minutes, so the page is
 * `force-dynamic`: a cached render would serve links that no longer work.
 *
 * Every entry also links to the profile's own page, where the whole profile is
 * shown before anything is edited. A card is a name, a city and one photo, so a
 * support call that starts with "my star sign is wrong" cannot be answered from
 * it, and the members list is searched by mobile number - which the queue does
 * not show. The entry carries the account id for exactly this, so the queue is
 * where the in-depth page is reached from - and the link names this queue, its
 * filter and the page of it, so the page's back link returns here, on the page
 * the reviewer was working through, rather than to the member.
 */
export const dynamic = 'force-dynamic';

export const metadata = { title: 'Profile review - Networth Matrimony Admin' };

function asStatus(value: string | undefined): ProfileReviewStatus {
  return value !== undefined && (PROFILE_REVIEW_STATUSES as readonly string[]).includes(value)
    ? (value as ProfileReviewStatus)
    : 'PENDING_REVIEW';
}

export default async function ProfilesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const status = asStatus(readParam(params, 'status'));
  const cursor = readParam(params, 'cursor');
  const search = readParam(params, 'q')?.trim() ?? '';

  const query = new URLSearchParams({ status });
  if (search !== '') {
    query.set('q', search);
  }
  if (cursor !== undefined) {
    query.set('cursor', cursor);
  }

  let list: AdminProfileList | null = null;
  let error: string | null = null;
  try {
    list = await adminFetch<AdminProfileList>(`/admin/profiles?${query.toString()}`);
  } catch (caught) {
    error = describeError(caught);
  }

  return (
    <>
      <h1>Profile review</h1>
      <p className="lede">
        Profiles submitted by members, oldest first. Until a profile is approved here, nobody else
        can find that member at all.
      </p>

      {/* One box for all three statuses: a reviewer looking for a member should
          not have to guess which tab that member is under. */}
      <form action="/profiles" method="get" className="filters">
        <input type="hidden" name="status" value={status} />
        <input
          type="search"
          name="q"
          defaultValue={search}
          placeholder="Search name, mobile or profile id"
          aria-label="Search profiles"
          style={{ minWidth: 260 }}
        />
        <button type="submit" className="button">
          Search
        </button>
        {search !== '' ? (
          <Link href={`/profiles?status=${status}`} className="chip">
            Clear
          </Link>
        ) : null}
      </form>

      <div className="filters">
        {PROFILE_REVIEW_STATUSES.map((value) => (
          <Link
            key={value}
            href={`/profiles?status=${value}`}
            className={value === status ? 'chip active' : 'chip'}
          >
            {PROFILE_STATUS_LABELS[value]}
          </Link>
        ))}
      </div>

      {error !== null ? <div className="error">{error}</div> : null}

      {list !== null ? (
        <div className="card">
          <CursorResetNotice reset={list.cursorReset} />
          {list.profiles.length === 0 ? (
            <p className="notice">
              {search !== ''
                ? `No profile matches “${search}” in this status.`
                : status === 'PENDING_REVIEW'
                  ? 'Nothing is waiting for review.'
                  : 'No profiles have this status.'}
            </p>
          ) : (
            <div
              style={{
                display: 'grid',
                gap: 24,
                gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))',
              }}
            >
              {list.profiles.map((profile) => (
                <div key={profile.id} style={{ display: 'grid', gap: 8 }}>
                  {profile.photo_url !== null ? (
                    /* A plain img, not next/image: the URL is a presigned S3 link
                       that expires in minutes and that the Next optimiser would
                       happily cache as if it were stable. */
                    <img
                      src={profile.photo_url}
                      alt={`Photo of ${profile.name}`}
                      style={{
                        width: '100%',
                        aspectRatio: '3 / 4',
                        objectFit: 'cover',
                        borderRadius: 12,
                        background: 'var(--surface, #f4f4f6)',
                      }}
                    />
                  ) : (
                    <div
                      style={{
                        width: '100%',
                        aspectRatio: '3 / 4',
                        borderRadius: 12,
                        background: 'var(--surface, #f4f4f6)',
                        display: 'grid',
                        placeItems: 'center',
                        color: 'var(--muted)',
                      }}
                    >
                      No photo
                    </div>
                  )}
                  <div>
                    <strong>{profile.name}</strong>
                    <div style={{ color: 'var(--muted)' }}>
                      {[profile.city, profile.age === null ? null : `${profile.age}`]
                        .filter((part) => part !== null)
                        .join(' · ')}
                    </div>
                    <div className="mono" style={{ color: 'var(--muted)' }}>
                      submitted {formatDateTime(profile.submitted_at)}
                    </div>
                    {profile.reviewed_at !== null ? (
                      <div className="mono" style={{ color: 'var(--muted)' }}>
                        reviewed {formatDateTime(profile.reviewed_at)}
                      </div>
                    ) : null}
                    {profile.rejection_reason !== null ? (
                      <div>{profile.rejection_reason}</div>
                    ) : null}
                  </div>
                  <Link
                    href={inDepthProfileHref('profiles', profile.user_id, status, cursor)}
                    className="btn-link"
                  >
                    View the full profile
                  </Link>
                  <ProfileReviewControls profileId={profile.id} status={profile.status} />
                  <ReasonActionButton
                    profileId={profile.id}
                    action={profile.status === 'SUSPENDED' ? 'restore' : 'suspend'}
                  />
                </div>
              ))}
            </div>
          )}
          <Pager
            path="/profiles"
            nextCursor={list.nextCursor}
            cursor={cursor}
            filters={{ status }}
          />
        </div>
      ) : null}
    </>
  );
}
