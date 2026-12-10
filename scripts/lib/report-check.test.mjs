/**
 * Tests for `npm run report:check`, against a throwaway repository rather than
 * this checkout.
 *
 * The check's whole job is to fail when the report no longer matches what the
 * tree measures, and the two bugs that would cost the most are the ones a
 * happy-path test misses: a check that reports the difference but returns
 * success, and one that names nothing so the reader has to diff it themselves.
 * So the cases below assert the exit code and the named lines.
 *
 * The last test drives the real CLI, not the function: it copies `scripts/` into
 * a temporary git repository with one commit, a stale report and four test-result
 * files, and runs `--check --last-code` there. That is the only way to see that
 * `process.exitCode` is actually set, which is what CI reads.
 */
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { MAX_DIFFERENCES, checkReport, differences } from './report-check.mjs';
import { formatReportDate, syncFacts } from './report-facts.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const fixture = (name) => readFileSync(join(here, '__fixtures__', name), 'utf8');

const scratch = [];

after(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

/** A collected pair of streams, so a test can assert on what was said. */
function recorder() {
  const out = [];
  const err = [];
  return {
    out,
    err,
    write: { out: (line) => out.push(line), err: (line) => err.push(line) },
  };
}

const summary = '1600 tests in 111 suites, 27 permission keys, commit 1a2b3c4, December 7, 2026.';

describe('differences', () => {
  test('names nothing when the two documents are the same', () => {
    assert.deepEqual(differences('a\nb\n', 'a\nb\n'), []);
  });

  test('names the line by number, with what it says and what it should say', () => {
    assert.deepEqual(differences('one\ntwo\nthree\n', 'one\nTWO\nthree\n'), [
      '  line 2 says: two',
      '  line 2 should say: TWO',
    ]);
  });

  test('numbers every line of a longer report', () => {
    // A report that agrees for a while and then drifts: the number must be the
    // report's own line, not an offset from the first difference.
    const before = 'a\nb\nc\nd\ne\n'.split('\n');
    const after = [...before];
    after[3] = 'D';
    assert.deepEqual(differences(before.join('\n'), after.join('\n')), [
      '  line 4 says: d',
      '  line 4 should say: D',
    ]);
  });

  test('reports a missing line without inventing what it says', () => {
    assert.deepEqual(differences('one\ntwo', 'one'), ['  line 2 says: two']);
  });

  test('reports an added line without claiming it was there', () => {
    assert.deepEqual(differences('one', 'one\ntwo'), ['  line 2 should say: two']);
  });

  test('stops at the cap and says there is more', () => {
    const before = Array.from({ length: 40 }, (_, i) => `old ${i}`).join('\n');
    const after = Array.from({ length: 40 }, (_, i) => `new ${i}`).join('\n');
    const lines = differences(before, after);

    assert.equal(lines.at(-1), '  ...more differences not shown.');
    assert.equal(lines.length, MAX_DIFFERENCES + 1);
  });
});

describe('checkReport', () => {
  test('passes an unchanged report and returns success', () => {
    const stream = recorder();
    const code = checkReport({
      current: 'same\n',
      expected: 'same\n',
      summary,
      write: stream.write,
    });

    assert.equal(code, 0);
    assert.deepEqual(stream.err, []);
    assert.deepEqual(stream.out, [`The report is current: ${summary}`]);
  });

  test('fails a report whose measured counts differ, and names the line', () => {
    const committed = [
      '# Report',
      '',
      '| Automated Tests | 1500 (1000 API + 500 Mobile) |',
      '| Status | All Gates Green |',
    ].join('\n');
    const measured = committed.replace('1500 (1000 API + 500 Mobile)', '1600 (1100 + 500)');

    const stream = recorder();
    const code = checkReport({
      current: committed,
      expected: measured,
      summary,
      write: stream.write,
    });

    // 1 is what CI reads: a check that printed the difference but exited 0
    // would pass every run.
    assert.equal(code, 1);
    assert.deepEqual(stream.out, []);
    assert.equal(stream.err[0], `The report is stale. Measured: ${summary}`);
    assert.deepEqual(stream.err.slice(1, 3), [
      '  line 3 says: | Automated Tests | 1500 (1000 API + 500 Mobile) |',
      '  line 3 should say: | Automated Tests | 1600 (1100 + 500) |',
    ]);
    assert.match(stream.err.join('\n'), /npm run report:build -- --last-code/);
  });

  test('still fails a one-character difference', () => {
    const stream = recorder();
    const code = checkReport({ current: 'x', expected: 'y', summary, write: stream.write });

    assert.equal(code, 1);
    assert.deepEqual(stream.err.slice(1, 3), ['  line 1 says: x', '  line 1 should say: y']);
  });
});

// ---------------------------------------------------------------------------
// The CLI, run for real
// ---------------------------------------------------------------------------

/**
 * A repository the builder can run against: the script copied in (because it
 * reads the report relative to its own location), four test-result files, the
 * permission catalogue, one code commit, and the stale report fixture.
 */
function makeReportRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'report-check-'));
  scratch.push(dir);

  cpSync(join(here, '..'), join(dir, 'scripts'), { recursive: true });
  mkdirSync(join(dir, 'docs/reports'), { recursive: true });
  writeFileSync(join(dir, 'docs/reports/PROJECT_STATUS_TILL_NOW.md'), fixture('report.before.md'));

  for (const workspace of ['apps/api', 'apps/admin', 'apps/mobile', 'packages/shared']) {
    mkdirSync(join(dir, workspace), { recursive: true });
    writeFileSync(
      join(dir, workspace, '.jest-results.json'),
      JSON.stringify({ numTotalTests: 1, numTotalTestSuites: 1 }),
    );
  }

  mkdirSync(join(dir, 'packages/shared/src/contracts'), { recursive: true });
  writeFileSync(
    join(dir, 'packages/shared/src/contracts/admin.ts'),
    [
      'export const ADMIN_PERMISSIONS = {',
      "  'users:read': {",
      "  'users:write': {",
      '} as const satisfies Record<string, unknown>;',
      '',
    ].join('\n'),
  );

  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' });
  git('init', '--quiet');
  git('config', 'user.email', 'report@example.test');
  git('config', 'user.name', 'Report check test');
  git('config', 'commit.gpgsign', 'false');
  // The files arrive as LF; a Windows checkout that converts on commit would
  // warn about every one of them and bury the failure being tested.
  git('config', 'core.autocrlf', 'false');
  git('add', '.');
  git('commit', '--quiet', '--message', 'initial');

  return dir;
}

/**
 * The report as it reads once it records what `makeReportRepo` set up: four
 * workspaces with one test and one suite each, two permission keys, and the
 * repository's own commit and date.
 *
 * Written with the builder's own `syncFacts` rather than by running the build,
 * because a build also prints a PDF and a machine without a working converter
 * would fail this test for a reason that has nothing to do with the check.
 */
function currentReport(dir) {
  const read = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
  const breakdown = ['1 API', '1 Admin', '1 Shared', '1 Mobile'];

  return syncFacts(fixture('report.before.md'), {
    tests: 4,
    suites: 4,
    permissionKeys: 2,
    commit: read('rev-parse', '--short', 'HEAD'),
    date: formatReportDate(read('show', '--no-patch', '--format=%cs', 'HEAD')),
    testsBreakdown: breakdown,
    suitesBreakdown: breakdown,
  });
}

/** Git, run inside a scratch repository. */
function gitIn(dir, ...args) {
  return execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
}

/** Commits the named files in the scratch repository and returns the new short hash. */
function commitIn(dir, message, files) {
  for (const file of files) gitIn(dir, 'add', file);
  gitIn(dir, 'commit', '--quiet', '--message', message);
  return gitIn(dir, 'rev-parse', '--short', 'HEAD');
}

/** Runs the copied builder exactly as `npm run report:check` would. */
function runReport(dir, ...args) {
  return spawnSync(process.execPath, [join(dir, 'scripts/build-status-report.mjs'), ...args], {
    cwd: dir,
    encoding: 'utf8',
  });
}

describe('the report:check command', () => {
  test('exits 1 and names the differing lines when the counts are stale', () => {
    const dir = makeReportRepo();
    const run = runReport(dir, '--check', '--last-code');

    assert.equal(run.status, 1, `${run.stdout}\n${run.stderr}`);
    assert.match(run.stderr, /The report is stale\. Measured: 4 tests in 4 suites/);
    // The fixture says one test in one suite; the results files measure four.
    assert.match(run.stderr, /line \d+ should say: \| Automated Tests\s+\| 4 \(/);
    assert.match(run.stderr, /npm run report:build -- --last-code/);
  });

  test('exits 0 once the report records the measured counts', () => {
    const dir = makeReportRepo();
    writeFileSync(join(dir, 'docs/reports/PROJECT_STATUS_TILL_NOW.md'), currentReport(dir));

    const checked = runReport(dir, '--check', '--last-code');
    assert.equal(checked.status, 0, checked.stderr || checked.stdout);
    assert.equal(checked.stderr, '');
    assert.match(checked.stdout, /The report is current: 4 tests in 4 suites/);
  });

  test('does not name a commit that only added a root markdown file', () => {
    const dir = makeReportRepo();
    const reportPath = join(dir, 'docs/reports/PROJECT_STATUS_TILL_NOW.md');
    // The report is written for the code commit first, so the only thing that
    // can make it stale is the README commit below being read as code.
    writeFileSync(reportPath, currentReport(dir));

    writeFileSync(join(dir, 'README.md'), '# Read me\n');
    const readme = commitIn(dir, 'README pointer', ['README.md']);
    commitIn(dir, 'report', ['docs/reports/PROJECT_STATUS_TILL_NOW.md']);

    const checked = runReport(dir, '--check', '--last-code');
    assert.equal(checked.status, 0, checked.stderr || checked.stdout);
    assert.doesNotMatch(
      checked.stdout,
      new RegExp(`commit ${readme}`),
      'a root markdown commit was named as the code commit',
    );
  });

  test('still names a root markdown commit that also changed code', () => {
    const dir = makeReportRepo();
    writeFileSync(join(dir, 'docs/reports/PROJECT_STATUS_TILL_NOW.md'), currentReport(dir));

    writeFileSync(join(dir, 'README.md'), '# Read me\n');
    mkdirSync(join(dir, 'src'), { recursive: true });
    writeFileSync(join(dir, 'src/app.ts'), 'export const app = 1;\n');
    const mixed = commitIn(dir, 'README and code', ['README.md', 'src/app.ts']);
    commitIn(dir, 'report', ['docs/reports/PROJECT_STATUS_TILL_NOW.md']);

    const checked = runReport(dir, '--check', '--last-code');
    assert.equal(checked.status, 1, checked.stdout);
    assert.match(checked.stderr, new RegExp(`commit ${mixed}`));
  });

  test('leaves the report untouched when it only checks', () => {
    const dir = makeReportRepo();
    const path = join(dir, 'docs/reports/PROJECT_STATUS_TILL_NOW.md');
    const before = readFileSync(path, 'utf8');

    runReport(dir, '--check', '--last-code');

    // A check that rewrote the file would be the verification that changes what
    // it verifies, which is what this whole path replaced.
    assert.equal(readFileSync(path, 'utf8'), before);
  });
});
