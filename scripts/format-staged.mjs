#!/usr/bin/env node
/**
 * Formats the staged files that Prettier owns, and stages the result.
 *
 * Run by the `pre-commit` hook simple-git-hooks installs. The point is that
 * drift cannot enter a commit at all: `format:check` in `verify` and CI finds it
 * afterwards, which is how 132 files once drifted while every gate stayed green.
 *
 * Only staged paths are touched, so a commit does not reformat the tree behind
 * the author, and the extension list matches the root `format:check` glob so the
 * hook and the gate agree about what is in scope. Files named in
 * `.prettierignore` (the report fixtures, Next's generated `next-env.d.ts`) are
 * skipped by Prettier itself, even when named explicitly.
 */
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

// The same set as the root `format` / `format:check` scripts, including the
// `.mjs` scripts that build the report and this hook itself. A hook narrower than
// the gate would let a drifted file through to CI; one broader than the gate
// would rewrite files CI never checks.
const FORMATTED = /\.(?:ts|tsx|js|jsx|mjs|cjs|json|md|yml|yaml)$/;

const git = (args) => execFileSync('git', args, { encoding: 'utf8' });

/**
 * The hash of the file as it sits in the working tree.
 *
 * Not `rev-parse :path`, which reads the index: before the `git add` below, the
 * index has not moved, so comparing it would find no change however much Prettier
 * rewrote. This is also why the hook can tell its own edits from the author's.
 */
const workingHash = (path) => {
  try {
    return git(['hash-object', '--', path]).trim();
  } catch {
    return null;
  }
};

const listPaths = (args) =>
  git([...args, '--name-only', '-z'])
    .split('\0')
    .filter(Boolean);

// ACMR: added, copied, modified, renamed. A staged deletion has no content to
// format, and naming one would make Prettier fail.
const staged = listPaths(['diff', '--cached', '--diff-filter=ACMR']);
const unstaged = new Set(listPaths(['diff']));

// A file with edits that are not staged would be committed in full by the
// `git add` below, sweeping in content the author has not reviewed. Leave those
// alone: `format:check` still covers them, and CI is the backstop.
const targets = staged.filter((path) => FORMATTED.test(path) && !unstaged.has(path));
if (targets.length === 0) process.exit(0);

const before = new Map(targets.map((path) => [path, workingHash(path)]));

// Invoked through this Node binary rather than `npx`: no shell, no `.cmd` shim
// to resolve, and the same Prettier the workspace already installed.
const prettier = createRequire(import.meta.url).resolve('prettier/bin/prettier.cjs');
execFileSync(process.execPath, [prettier, '--write', '--log-level', 'warn', ...targets], {
  stdio: 'inherit',
});

// `--write` leaves the reformatted content in the working tree while the index
// still holds the pre-format blob, so the commit would carry the unformatted
// version. Stage the files Prettier actually rewrote.
const changed = targets.filter((path) => workingHash(path) !== before.get(path));
if (changed.length === 0) process.exit(0);

git(['add', '--', ...changed]);

console.log(`Prettier formatted ${changed.length} staged file(s), which are restaged:`);
for (const path of changed) console.log(`  ${path}`);
