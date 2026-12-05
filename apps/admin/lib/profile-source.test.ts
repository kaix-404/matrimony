import { inDepthProfileHref, profileBackLink } from './profile-source';

/**
 * The in-depth page's back link.
 *
 * The failure this guards is quiet: a link that returns to the wrong queue is
 * still a working link, so nothing reports it, and a reviewer simply loses the
 * place they were working through.
 */
describe('inDepthProfileHref', () => {
  it('names the queue and keeps its filter', () => {
    expect(inDepthProfileHref('profiles', 'user_1', 'APPROVED')).toBe(
      '/users/user_1/profile?from=profiles&status=APPROVED',
    );
  });

  it('carries the page of the queue it was opened from', () => {
    expect(inDepthProfileHref('profiles', 'user_1', 'APPROVED', 'profile_row_9')).toBe(
      '/users/user_1/profile?from=profiles&status=APPROVED&cursor=profile_row_9',
    );
  });

  it('leaves the filter off when the queue has none', () => {
    expect(inDepthProfileHref('reports', 'user_1')).toBe('/users/user_1/profile?from=reports');
  });

  it('drops a status the queue does not accept rather than passing it on', () => {
    // `DRAFT` is not one of the review queue's filters, so a hand-edited URL
    // must land on the queue itself, not on a list that matches nothing.
    expect(inDepthProfileHref('profiles', 'user_1', 'DRAFT')).toBe(
      '/users/user_1/profile?from=profiles',
    );
    expect(inDepthProfileHref('photos', 'user_1', 'SUSPENDED')).toBe(
      '/users/user_1/profile?from=photos',
    );
  });

  it('encodes the account id rather than pasting it into the path', () => {
    expect(inDepthProfileHref('photos', 'user/1')).toBe('/users/user%2F1/profile?from=photos');
  });
});

describe('profileBackLink', () => {
  it('returns to the member account when no queue is named', () => {
    expect(profileBackLink(undefined, undefined, 'user_1')).toEqual({
      href: '/users/user_1',
      label: 'the member',
    });
  });

  it('returns to the queue that named it, with its filter', () => {
    expect(profileBackLink('photos', 'PENDING_REVIEW', 'user_1')).toEqual({
      href: '/photos?status=PENDING_REVIEW',
      label: 'the photo review queue',
    });
  });

  it('returns to the same page of the queue', () => {
    expect(profileBackLink('photos', 'PENDING_REVIEW', 'user_1', 'photo_7')).toEqual({
      href: '/photos?status=PENDING_REVIEW&cursor=photo_7',
      label: 'the photo review queue',
    });
  });

  it('keeps the page when the queue has no filter at all', () => {
    expect(profileBackLink('reports', undefined, 'user_1', 'rep_3')).toEqual({
      href: '/reports?cursor=rep_3',
      label: 'the moderation queue',
    });
  });

  it('returns to the queue without a filter it does not accept', () => {
    expect(profileBackLink('verifications', 'OPEN', 'user_1')).toEqual({
      href: '/verifications',
      label: 'the identity checks',
    });
  });

  it('refuses a source the URL made up, rather than following it', () => {
    // The point of names is that a crafted `from` cannot send an administrator
    // to another site; it falls back to the member account instead.
    expect(profileBackLink('https://example.test', undefined, 'user_1')).toEqual({
      href: '/users/user_1',
      label: 'the member',
    });
  });
});
