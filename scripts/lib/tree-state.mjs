/**
 * The git half of `scripts/check-tree-unchanged.mjs`: what the tree looks like,
 * and how two looks differ.
 *
 * It takes the directory to read rather than assuming the checkout this file
 * sits in, because the tests drive it against a throwaway repository. That is
 * the only reason it lives apart from the CLI — both bugs in this guard so far
 * were found by hand, after the fact, and both would have failed a test.
 *
 * The comparison is against a snapshot rather than against "is the tree clean":
 * a developer runs `verify` with work in progress all the time, and only a file
 * whose state changed *during* the run is the run's doing.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' });
}

/** A `??` entry is a file nothing tracks; every other code is a tracked change. */
const untracked = (code) => code === '??';

const deleted = (code) => code.trim() === 'D';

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
export function changedPaths(cwd) {
  const changes = {};
  for (const line of git(cwd, ['status', '--porcelain=v1', '--untracked-files=all']).split('\n')) {
    if (line.trim() === '') continue;
    // A rename is reported as `old -> new`; the destination is the path that
    // exists afterwards, which is the one worth naming.
    const path = line.slice(3).split(' -> ').pop().trim();
    changes[path] = line.slice(0, 2);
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
 * A path with no content to hash (deleted, or a directory) is marked instead.
 */
function contentHashes(cwd, paths) {
  const hashes = {};
  for (const path of paths) {
    try {
      hashes[path] = createHash('sha256')
        .update(readFileSync(join(cwd, path)))
        .digest('hex');
    } catch {
      hashes[path] = 'missing';
    }
  }
  return hashes;
}

export function snapshot(cwd) {
  const names = changedPaths(cwd);
  return { names, content: contentHashes(cwd, Object.keys(names)) };
}

/**
 * What changed between two snapshots, as one line per difference.
 *
 * Pure: no git, no filesystem, so every branch can be exercised directly.
 */
export function differences(before, after) {
  const changed = [];

  for (const [path, code] of Object.entries(after.names)) {
    if (!(path in before.names)) {
      if (untracked(code)) changed.push(`${path} is a new file that the commit does not contain`);
      else if (deleted(code)) changed.push(`${path} was deleted during the run`);
      else changed.push(`${path} was clean and is now modified (${code.trim() || 'modified'})`);
    } else if (before.names[path] !== code) {
      changed.push(`${path} changed from "${before.names[path]}" to "${code}"`);
    }
  }

  // A path that was dirty and is now clean was also rewritten — by a step that
  // reverted it. That is still the run editing the tree, and worth knowing.
  for (const [path, code] of Object.entries(before.names)) {
    if (path in after.names) continue;
    changed.push(
      untracked(code)
        ? `${path} was an untracked file and is now gone`
        : `${path} was modified and is now clean`,
    );
  }

  // Same set of paths and the same codes, different bytes: the file was already
  // dirty and the run wrote to it again.
  for (const [path, code] of Object.entries(after.names)) {
    if (!(path in before.names) || before.names[path] !== code) continue;
    if (before.content[path] !== after.content[path]) {
      const state = untracked(code) ? 'untracked' : 'modified';
      changed.push(`${path} was already ${state} and its content changed during the run`);
    }
  }

  return changed;
}
