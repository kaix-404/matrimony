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
 * the build, so it is documentation too. Markdown anywhere else stays code: a
 * `.md` inside a package is next to that package's behaviour, and counting it
 * as code costs one harmless bump, while the other mistake costs a rule that
 * quietly treats a shipped file as prose.
 */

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
  return !name.includes('/') && name.toLowerCase().endsWith('.md');
}

/** Whether any of the changed paths is code, so an empty list is not code. */
export function changesCode(paths) {
  return paths.some((path) => !isDocumentation(path));
}
