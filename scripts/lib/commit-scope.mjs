/**
 * Which changed paths count as documentation rather than code.
 *
 * The status report names the newest commit that changed *code*, so the
 * docs-only bump that updates the report does not become the commit the report
 * describes. That decision is a path rule, and it lives here so one test can
 * state it instead of two call sites agreeing by accident.
 *
 * `docs/` was the whole rule until a pointer added to `README.md` was counted as
 * code and forced a report bump for a page that only explains how to install
 * pandoc. A markdown file at the repository root is read by people, not run by
 * the build, so it is documentation too.
 *
 * A README or AGENTS file inside a package is documentation for the same
 * reason: people read it, the build never opens it. `apps/mobile/README.md`
 * forced a bump for a note about JDK 17, and the bump then described a commit
 * that changed no behaviour. The rule names those two files rather than every
 * `.md` in a package, because other markdown can sit next to behaviour that is
 * shipped, and counting that as prose is the mistake worth avoiding.
 */

/** File names that are documentation wherever they sit. */
const DOCUMENTATION_NAMES = new Set(['readme.md', 'agents.md']);

/** A path git reported in `--name-only` output, with its separators normalised. */
function normalise(path) {
  return path.trim().replace(/\\/g, '/');
}

/** Whether one changed path is documentation. */
export function isDocumentation(path) {
  const name = normalise(path);
  if (name === '') return false;
  if (name.startsWith('docs/')) return true;
  // Root-level markdown: README.md, AGENTS.md and the like.
  if (!name.includes('/') && name.toLowerCase().endsWith('.md')) return true;
  // A README or AGENTS file in a package is prose too, wherever it sits.
  return DOCUMENTATION_NAMES.has(name.split('/').pop().toLowerCase());
}

/**
 * Whether one path is a prose document the copy checks read.
 *
 * The checks that compare a sentence with a setting (`token-copy:check`,
 * `providers:check`) read `docs/` and used to read nothing else, so a wrong
 * lifetime or a swapped supplier in a package README went unread. A README is
 * documentation by the same rule as above, so scanning it is the same decision
 * as giving it a report bump, not a second one.
 */
export function isScannedDocument(path) {
  return normalise(path).toLowerCase().endsWith('.md') && isDocumentation(path);
}

/** Whether any of the changed paths is code, so an empty list is not code. */
export function changesCode(paths) {
  return paths.some((path) => !isDocumentation(path));
}
