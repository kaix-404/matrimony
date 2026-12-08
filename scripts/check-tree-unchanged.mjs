#!/usr/bin/env node
/**
 * Fails a run that leaves the tree different from the commit it started on.
 *
 * Used in two places: at either end of `npm run verify`, and at either end of
 * CI's job, which runs its steps individually rather than through that chain.
 *
 * `verify` used to end by rebuilding the status report and by building the admin
 * app, which rewrote `next-env.d.ts`; both changed the tree they were judging.
 * That was fixed, but nothing stopped the next step from writing again — a
 * format step, a codegen step, a test that touches a fixture. So the run now
 * records the tracked state before it starts and compares it at the end, naming
 * whatever moved.
 *
 * It compares against a snapshot rather than checking that the tree is clean,
 * because a developer runs `verify` with work in progress all the time. A dirty
 * file that was dirty before the run is their work, not this command's; only a
 * file whose state changed *during* the run is reported.
 *
 * Untracked paths count too. A step that drops a new file into the repository
 * changes the tree just as much as one that edits a tracked file — it is an
 * artifact nobody meant to commit, and the next `git add -A` would take it. What
 * stays out is ignored output: `node_modules`, `.next`, the mobile exports. That
 * is rebuildable and every step writes it, so counting it would make the guard
 * meaningless.
 *
 * Two modes, called from either end of the chain:
 *   --save   record the tracked state to the git directory
 *   --check  compare, name the differences, exit non-zero
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const gitDir = execFileSync('git', ['rev-parse', '--absolute-git-dir'], {
  cwd: root,
  encoding: 'utf8',
}).trim();
// In the git directory, so it is never itself a change to the tree, and so two
// runs in the same checkout agree on where it lives.
const snapshotPath = join(gitDir, 'verify-tree-snapshot.json');

/**
 * Every path in the tree that the commit does not own, and what kind of change
 * it is.
 *
 * `--untracked-files=all` lists new files individually instead of collapsing a
 * new directory to `dir/`, so a file appearing inside one is noticed too. Git
 * leaves ignored paths out of `status` unless asked, which is exactly the filter
 * wanted here. The two-character code is kept because a step that only stages a
 * file still changed the tree: ` M` becoming `M ` is a difference, not a match.
 */
function changedPaths() {
  const output = execFileSync('git', ['status', '--porcelain=v1', '--untracked-files=all'], {
    cwd: root,
    encoding: 'utf8',
  });

  const changes = new Map();
  for (const line of output.split('\n')) {
    if (line.trim() === '') continue;
    const code = line.slice(0, 2);
    // A rename is reported as `old -> new`; the destination is the path that
    // exists afterwards, which is the one worth naming.
    const path = line.slice(3).split(' -> ').pop().trim();
    changes.set(path, code);
  }
  return changes;
}

/**
 * The content of each changed path, so a second write is noticed.
 *
 * The status codes alone are not enough: a file that was already dirty and gets
 * written again during the run keeps the same ` M`, so comparing codes alone
 * reports nothing. That is the case a developer running `verify` mid-change is
 * most likely to hit. Hashing each path individually — rather than the whole
 * diff — is what lets the report name the file that actually changed instead of
 * every file that happened to be dirty.
 *
 * A deleted path has no content to hash, so it is marked instead.
 */
function contentHashes(paths) {
  const hashes = {};
  for (const path of paths) {
    try {
      hashes[path] = createHash('sha256')
        .update(readFileSync(join(root, path)))
        .digest('hex');
    } catch {
      hashes[path] = 'missing';
    }
  }
  return hashes;
}

function snapshot() {
  const names = Object.fromEntries(changedPaths());
  return { names, content: contentHashes(Object.keys(names)) };
}

function save() {
  writeFileSync(snapshotPath, JSON.stringify(snapshot(), null, 2));
  console.log('Recorded the tracked state this run starts from.');
}

function check() {
  if (!existsSync(snapshotPath)) {
    throw new Error(
      'No starting snapshot: run this through `npm run verify` or CI (both save one first) rather ' +
        'than `--check` on its own.',
    );
  }

  const before = JSON.parse(readFileSync(snapshotPath, 'utf8'));
  const after = snapshot();
  const changed = [];

  /** An untracked path is `??` in `git status`; everything else is a change to a tracked file. */
  const untracked = (code) => code === '??';

  for (const [path, code] of Object.entries(after.names)) {
    if (!(path in before.names)) {
      changed.push(
        untracked(code)
          ? `  ${path} is a new file that the commit does not contain`
          : `  ${path} was clean and is now modified (${code.trim() || 'modified'})`,
      );
    } else if (before.names[path] !== code) {
      changed.push(`  ${path} changed from "${before.names[path]}" to "${code}"`);
    }
  }
  // A path that was dirty and is now clean was also rewritten — by a step that
  // reverted it. That is still the run editing the tree, and worth knowing.
  for (const [path, code] of Object.entries(before.names)) {
    if (path in after.names) continue;
    changed.push(
      untracked(code)
        ? `  ${path} was an untracked file and is now gone`
        : `  ${path} was modified and is now clean`,
    );
  }
  // Same set of paths and the same codes, different bytes: the file was already
  // dirty and the run wrote to it again.
  for (const [path, code] of Object.entries(after.names)) {
    if (!(path in before.names) || before.names[path] !== code) continue;
    if (before.content[path] !== after.content[path]) {
      const state = untracked(code) ? 'untracked' : 'modified';
      changed.push(`  ${path} was already ${state} and its content changed during the run`);
    }
  }

  if (changed.length === 0) {
    console.log('Nothing in the tree changed during the run.');
    return;
  }

  console.error('This run changed the tree, so what it reported cannot be reproduced from the');
  console.error('commit alone. Each of these changed during the run:');
  for (const line of changed) console.error(line);
  console.error(
    'A step is writing into the tree: make it check instead, or — if the output is genuinely ' +
      'disposable — ignore it, the way the build output already is.',
  );
  process.exitCode = 1;
}

if (process.argv.includes('--save')) {
  save();
} else if (process.argv.includes('--check')) {
  check();
} else {
  throw new Error('Pass `--save` or `--check`.');
}
