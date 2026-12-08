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
 * records the tree before it starts and compares it at the end, naming whatever
 * moved.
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
 * The reading and comparing live in `lib/tree-state.mjs`, which takes the
 * directory to read: the tests drive it against a throwaway repository, which a
 * CLI that assumes its own checkout could not be.
 *
 * Two modes, called from either end of the chain:
 *   --save   record the tree to the git directory
 *   --check  compare, name the differences, exit non-zero
 *
 * `--snapshot <path>` moves the recorded file, for a guard nested inside another.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { differences, snapshot } from './lib/tree-state.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const gitDir = execFileSync('git', ['rev-parse', '--absolute-git-dir'], {
  cwd: root,
  encoding: 'utf8',
}).trim();
/**
 * Where the starting snapshot goes.
 *
 * In the git directory by default, so it is never itself a change to the tree
 * and two runs in the same checkout agree on where it lives. `--snapshot` moves
 * it, because CI's guard wraps the whole job and `verify`'s wraps the chain
 * inside it: on one path the inner save would overwrite the outer one, and the
 * outer check would then quietly compare against the wrong starting point.
 */
function snapshotLocation() {
  const flag = process.argv.indexOf('--snapshot');
  if (flag === -1) return join(gitDir, 'verify-tree-snapshot.json');

  const value = process.argv[flag + 1] ?? '';
  if (value === '' || value.startsWith('--')) {
    throw new Error('--snapshot needs a file path: `--snapshot <path>`.');
  }
  return resolve(root, value);
}

const snapshotPath = snapshotLocation();

function save() {
  writeFileSync(snapshotPath, JSON.stringify(snapshot(root), null, 2));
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
  const changed = differences(before, snapshot(root));

  if (changed.length === 0) {
    console.log('Nothing in the tree changed during the run.');
    return;
  }

  console.error('This run changed the tree, so what it reported cannot be reproduced from the');
  console.error('commit alone. Each of these changed during the run:');
  for (const line of changed) console.error(`  ${line}`);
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
