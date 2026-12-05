import Link from 'next/link';
import type { AdminProfileDetail } from '@matrimony/shared';
import { adminFetch } from '@/lib/api';
import { describeError } from '@/lib/errors';
import { PROFILE_READ_ROWS, displayValue } from '@/lib/profile-fields';
import { profileBackLink } from '@/lib/profile-source';
import { readParam } from '@/lib/query';
import { ProfileEditForm } from './profile-form';

/**
 * One member's profile, in full.
 *
 * The member view (`/users/[id]`) answers "why can this person not browse" and
 * deliberately carries no profile content; this page is the other half, behind
 * its own `profile:read` grant, for the support call that starts with "my city is
 * wrong" or "my star sign is wrong".
 *
 * Everything is shown before anything can be edited: an administrator correcting
 * a field should be looking at the profile it belongs to, not at a form that only
 * shows the editable subset. That includes the photos, read-only and signed at
 * read time: without them a correction call about "my best photo is missing"
 * would have to be answered from the photo queue, by status and across members.
 *
 * The way back is the screen the page was opened from (`from`, that screen's
 * own filter in `status` and the page of it in `cursor`): a reviewer working a
 * queue returns to that page of it rather than landing on the member's account,
 * which is the other half of what they were reading. The names are resolved in
 * `lib/profile-source` rather than used as a path, so a crafted URL cannot turn
 * the link into a redirect anywhere, and a URL with no `from` returns to the
 * member, as before.
 */
export const dynamic = 'force-dynamic';

export const metadata = { title: 'Member profile - Networth Matrimony Admin' };

export default async function MemberProfilePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id } = await params;
  const search = await searchParams;
  const back = profileBackLink(
    readParam(search, 'from'),
    readParam(search, 'status'),
    id,
    readParam(search, 'cursor'),
  );

  let profile: AdminProfileDetail | null = null;
  let error: string | null = null;
  try {
    profile = await adminFetch<AdminProfileDetail>(
      `/admin/users/${encodeURIComponent(id)}/profile`,
    );
  } catch (caught) {
    error = describeError(caught);
  }

  return (
    <>
      <p>
        <Link href={back.href}>&larr; Back to {back.label}</Link>
      </p>

      <h1>Profile</h1>

      {error !== null ? <div className="error">{error}</div> : null}

      {profile !== null ? (
        <>
          <p className="lede">
            {profile.first_name} {profile.last_name ?? ''} · {profile.status} ·{' '}
            {profile.date_of_birth}
          </p>

          <dl>
            {PROFILE_READ_ROWS.map((row) => (
              <div key={row.key}>
                <dt>{row.label}</dt>
                <dd>{displayValue(profile[row.key])}</dd>
              </div>
            ))}
          </dl>

          <h2>Photos</h2>
          {profile.photos.length === 0 ? (
            <p className="notice">
              No photos, so this member cannot appear in discovery with an image.
            </p>
          ) : (
            <ul
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fill, minmax(120px, 1fr))',
                gap: 16,
                listStyle: 'none',
                padding: 0,
                margin: 0,
              }}
            >
              {profile.photos.map((photo) => (
                <li key={photo.id} style={{ display: 'grid', gap: 4 }}>
                  {/* A plain img, not next/image: the URL is a presigned S3 link
                      that expires in minutes and that the Next optimiser would
                      cache as if it were stable. */}
                  <img
                    src={photo.url}
                    alt={`Photo ${photo.photo_type.toLowerCase()} of ${profile.first_name}`}
                    style={{
                      width: '100%',
                      aspectRatio: '3 / 4',
                      objectFit: 'cover',
                      borderRadius: 12,
                      background: 'var(--surface, #f4f4f6)',
                    }}
                  />
                  <span className="mono">
                    {photo.status}
                    {photo.is_primary ? ' · primary' : ''}
                  </span>
                  {photo.rejection_reason !== null ? (
                    <small className="mono">{photo.rejection_reason}</small>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
          <p className="lede">
            Read-only, in the order discovery lists them: approving or rejecting a photo is the
            photo queue&rsquo;s job.
          </p>

          <h2>Correct this profile</h2>
          <p className="lede">
            Every change is written to the audit log with the reason you give, and the profile stays
            in its current moderation state — editing is not a review decision. Gender, education,
            profession and community are not editable here: gender is identity, and the rest are
            master-list values with their own admin screens.
          </p>
          <ProfileEditForm profile={profile} />
        </>
      ) : null}
    </>
  );
}
