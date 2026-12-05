/**
 * Says that the page a link named is gone, so the first page is what is shown.
 *
 * A cursor is carried in the URL: the console puts it in its profile links, and
 * a bookmark keeps it for months. By the time it is followed the row it names
 * can have left the list — an awaiting profile that was approved is in another
 * status now — and the API answers that with the list's first page rather than
 * an empty one. Without this, that first page is indistinguishable from the
 * page the link asked for, and an administrator who came back to "their" page
 * has no way to tell that it was reloaded from the top.
 *
 * The copy is one sentence for every list, because the reason is the same on
 * all of them: the row moved on, or the link is older than the list.
 */
export function CursorResetNotice({ reset }: { reset: boolean }) {
  if (!reset) {
    return null;
  }

  return (
    <p className="notice">
      The page you came from is no longer in this list — the row it ended on has since been decided,
      filtered out or deleted — so this is the first page.
    </p>
  );
}
