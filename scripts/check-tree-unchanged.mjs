#!/usr/bin/env node
/**
 * Fails a run that leaves a tracked file modified.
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
 * file whose state changed *during* the run is reported. Untracked and ignored
 * paths are left out entirely: build output is not the tree this guards.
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
 * Every tracked path with uncommitted changes, and what kind of change it is.
 *
 * `--untracked-files=no` keeps build output and ignored files out of it, and the
 * two-character code is kept because a step that only stages a file still
 * changed the tree: ` M` becoming `M ` is a difference, not a match.
 */
function trackedChanges() {
  const output = execFileSync('git', ['status', '--porcelain=v1', '--untracked-files=no'], {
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
  const names = Object.fromEntries(trackedChanges());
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

  for (const [path, code] of Object.entries(after.names)) {
    if (!(path in before.names)) {
      changed.push(`  ${path} was clean and is now modified (${code.trim() || 'modified'})`);
    } else if (before.names[path] !== code) {
      changed.push(`  ${path} changed from "${before.names[path]}" to "${code}"`);
    }
  }
  // A path that was dirty and is now clean was also rewritten — by a step that
  // reverted it. That is still `verify` editing the tree, and worth knowing.
  for (const path of Object.keys(before.names)) {
    if (!(path in after.names)) changed.push(`  ${path} was modified and is now clean`);
  }
  // Same set of paths and the same codes, different bytes: the file was already
  // dirty and the run wrote to it again.
  for (const [path, code] of Object.entries(after.names)) {
    if (!(path in before.names) || before.names[path] !== code) continue;
    if (before.content[path] !== after.content[path]) {
      changed.push(`  ${path} was already modified and its content changed during the run`);
    }
  }

  if (changed.length === 0) {
    console.log('No tracked file changed during the run.');
    return;
  }

  console.error('This run modified tracked files, so what it reported is not reproducible from');
  console.error('what it checked. Each of these changed during the run:');
  for (const line of changed) console.error(line);
  console.error(
    'A verification step is writing to the tree: make it check instead, or stop tracking the ' +
      'file it generates.',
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
