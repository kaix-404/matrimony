import { ADMIN_VERIFICATION_STATUSES, PHOTO_STATUSES, REPORT_STATUSES } from '@matrimony/shared';
import { PROFILE_REVIEW_STATUSES } from './profile-review';

/**
 * Where a profile's in-depth page was opened from, so its back link returns
 * there.
 *
 * The page is linked from five screens, and only one of them is a member's
 * account: a reviewer working the profile queue, the photo queue, the moderation
 * queue or the identity checks arrives from a list, and "Back to the member"
 * would drop them on a screen they never opened. The source is a name rather
 * than a path taken from the URL, because a path read back out of a query
 * string is an open redirect; each name is resolved here, against a fixed path
 * and the statuses that path's own filter accepts.
 *
 * The filter is carried and the page within it is not: an in-depth page does
 * not know which page of a queue it was opened from, and a status the surface
 * does not accept is dropped rather than passed on, so a hand-edited URL lands
 * on that queue's first page instead of a list that matches nothing.
 */
export type ProfileSource = 'profiles' | 'photos' | 'reports' | 'verifications';

/** One screen that links the in-depth page: its path, its label and its filters. */
const SURFACES: Record<
  ProfileSource,
  { path: string; label: string; statuses: readonly string[] }
> = {
  profiles: {
    path: '/profiles',
    label: 'the profile review queue',
    statuses: PROFILE_REVIEW_STATUSES,
  },
  photos: { path: '/photos', label: 'the photo review queue', statuses: PHOTO_STATUSES },
  reports: { path: '/reports', label: 'the moderation queue', statuses: REPORT_STATUSES },
  verifications: {
    path: '/verifications',
    label: 'the identity checks',
    statuses: ADMIN_VERIFICATION_STATUSES,
  },
};

function isSource(value: string): value is ProfileSource {
  return Object.prototype.hasOwnProperty.call(SURFACES, value);
}

/** The status the surface's own URL accepts, or nothing. */
function accepted(source: ProfileSource, status: string | undefined): string | undefined {
  if (status === undefined) return undefined;
  return SURFACES[source].statuses.includes(status) ? status : undefined;
}

/**
 * The in-depth profile page's URL, as one of the screens that link it builds it.
 *
 * `status` is that screen's current filter, so the back link can restore it;
 * a surface with no filter in its URL (a report's detail page) passes nothing.
 */
export function inDepthProfileHref(source: ProfileSource, userId: string, status?: string): string {
  const query = new URLSearchParams({ from: source });
  const kept = accepted(source, status);
  if (kept !== undefined) {
    query.set('status', kept);
  }
  return `/users/${encodeURIComponent(userId)}/profile?${query.toString()}`;
}

/**
 * The in-depth page's back link, from the `from` and `status` it was given.
 *
 * With no `from` — opened from a member's account, or a URL typed by hand —
 * the back link is the member account, which is the page the console has always
 * returned to. An unknown `from` falls back the same way rather than rendering
 * a link to wherever the URL points.
 */
export function profileBackLink(
  from: string | undefined,
  status: string | undefined,
  userId: string,
): { href: string; label: string } {
  if (from === undefined || !isSource(from)) {
    return { href: `/users/${encodeURIComponent(userId)}`, label: 'the member' };
  }

  const surface = SURFACES[from];
  const kept = accepted(from, status);
  return {
    href: kept === undefined ? surface.path : `${surface.path}?status=${encodeURIComponent(kept)}`,
    label: surface.label,
  };
}
