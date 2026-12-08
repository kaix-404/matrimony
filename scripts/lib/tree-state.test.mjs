/**
 * Tests for the tree guard, against a throwaway repository rather than this
 * checkout.
 *
 * Both bugs in the guard so far were found by hand, after they were committed:
 * one compared status codes and missed a second write to an already-dirty file,
 * and one hashed the whole diff and blamed every dirty file rather than the one
 * that changed. Neither would have survived a test, so each case below is one
 * that a plausible implementation gets wrong.
 *
 * Every test builds its own repository: a tracked file, a `.gitignore` with an
 * ignored directory, one commit. The guard is then driven with a real snapshot,
 * a real filesystem change, and a second real snapshot — no mocking of git.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';

import { differences, snapshot } from './tree-state.mjs';

const repos = [];

after(() => {
  for (const dir of repos) rmSync(dir, { recursive: true, force: true });
});

/** A repository with one commit and one ignored directory, in the temp folder. */
function makeRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'tree-state-'));
  repos.push(dir);
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' });

  git('init', '--quiet');
  git('config', 'user.email', 'guard@example.test');
  git('config', 'user.name', 'Tree guard test');
  git('config', 'commit.gpgsign', 'false');
  writeFileSync(join(dir, '.gitignore'), 'ignored/\n');
  writeFileSync(join(dir, 'tracked.txt'), 'one\n');
  git('add', '.');
  git('commit', '--quiet', '--message', 'initial');

  return {
    dir,
    git,
    write: (path, content) => {
      mkdirSync(join(dir, path, '..'), { recursive: true });
      writeFileSync(join(dir, path), content);
    },
    remove: (path) => unlinkSync(join(dir, path)),
  };
}

describe('a run that changes nothing', () => {
  test('reports nothing on an untouched tree', () => {
    const repo = makeRepo();
    assert.deepEqual(differences(snapshot(repo.dir), snapshot(repo.dir)), []);
  });

  test('does not blame work that was already in progress', () => {
    const repo = makeRepo();
    repo.write('tracked.txt', 'edited before the run\n');

    // Dirty before and dirty after, with the same bytes: not the run's doing.
    assert.deepEqual(differences(snapshot(repo.dir), snapshot(repo.dir)), []);
  });
});

describe('a run that adds a file', () => {
  test('reports a new untracked file by name', () => {
    const repo = makeRepo();
    const before = snapshot(repo.dir);
    repo.write('report.pdf', 'binary-ish\n');

    assert.deepEqual(differences(before, snapshot(repo.dir)), [
      'report.pdf is a new file that the commit does not contain',
    ]);
  });

  test('reports a file inside a new directory by its own path', () => {
    const repo = makeRepo();
    const before = snapshot(repo.dir);
    repo.write('apps/admin/.next/types/routes.d.ts', 'export {};\n');

    // `--untracked-files` must list files, not collapse the directory to
    // `apps/`: a directory that merely appeared says nothing about what is in it.
    assert.deepEqual(differences(before, snapshot(repo.dir)), [
      'apps/admin/.next/types/routes.d.ts is a new file that the commit does not contain',
    ]);
  });

  test('ignores a file that .gitignore covers', () => {
    const repo = makeRepo();
    const before = snapshot(repo.dir);
    repo.write('ignored/bundle.js', 'built\n');
    repo.write('ignored/nested/deep.js', 'built\n');

    assert.deepEqual(differences(before, snapshot(repo.dir)), []);
  });
});

describe('a run that rewrites a file it did not create', () => {
  test('reports a second write to an already-dirty file', () => {
    const repo = makeRepo();
    repo.write('tracked.txt', 'dirty before the run\n');
    const before = snapshot(repo.dir);
    repo.write('tracked.txt', 'dirty, and rewritten by the run\n');

    // The status code is ` M` in both snapshots, so only the content shows this.
    assert.deepEqual(differences(before, snapshot(repo.dir)), [
      'tracked.txt was already modified and its content changed during the run',
    ]);
  });

  test('names only the file that changed, not every dirty file', () => {
    const repo = makeRepo();
    repo.write('tracked.txt', 'dirty before the run\n');
    repo.write('other.txt', 'tracked, also dirty\n');
    repo.git('add', 'other.txt');
    repo.write('other.txt', 'and edited before the run too\n');
    const before = snapshot(repo.dir);
    repo.write('tracked.txt', 'rewritten by the run\n');

    // A whole-tree digest would have blamed both.
    assert.deepEqual(differences(before, snapshot(repo.dir)), [
      'tracked.txt was already modified and its content changed during the run',
    ]);
  });

  test('reports a file the run staged', () => {
    const repo = makeRepo();
    repo.write('tracked.txt', 'edited before the run\n');
    const before = snapshot(repo.dir);
    repo.git('add', 'tracked.txt');

    // Still ` M` in content terms, but the index moved: the tree changed.
    assert.deepEqual(differences(before, snapshot(repo.dir)), [
      'tracked.txt changed from " M" to "M "',
    ]);
  });
});

describe('a run that removes a file', () => {
  test('reports a deleted tracked file', () => {
    const repo = makeRepo();
    const before = snapshot(repo.dir);
    repo.remove('tracked.txt');

    assert.deepEqual(differences(before, snapshot(repo.dir)), [
      'tracked.txt was deleted during the run',
    ]);
  });

  test('reports an untracked file that appeared and then went away', () => {
    const repo = makeRepo();
    repo.write('scratch.txt', 'temporary\n');
    const before = snapshot(repo.dir);
    repo.remove('scratch.txt');

    assert.deepEqual(differences(before, snapshot(repo.dir)), [
      'scratch.txt was an untracked file and is now gone',
    ]);
  });

  test('reports a tracked file restored to its committed content', () => {
    const repo = makeRepo();
    repo.write('tracked.txt', 'edited before the run\n');
    const before = snapshot(repo.dir);
    repo.git('checkout', '--', 'tracked.txt');

    assert.deepEqual(differences(before, snapshot(repo.dir)), [
      'tracked.txt was modified and is now clean',
    ]);
  });
});
