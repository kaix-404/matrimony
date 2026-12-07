#!/usr/bin/env node
/**
 * Renders the client status report's HTML, plain-text and PDF copies from the
 * markdown, and records the counts that must not be typed by hand.
 *
 * The report goes to the client as copies of one markdown file. Copies drift —
 * the HTML once reached the client still showing a build from three weeks
 * earlier, contradicting the markdown in the same folder — so the content lives
 * in the markdown and this script produces the others from it, which makes them
 * disagree by construction rather than by accident.
 *
 * THE COUNTS ARE MEASURED
 * -----------------------
 * The number of tests, the number of suites and the size of the permission
 * catalogue used to be edited by hand, and they were wrong between the commit
 * that changed the code and the commit that remembered to change the number. So
 * they are read from the runs themselves: each workspace's `npm test` writes
 * Jest's own JSON result to `.jest-results.json`, the permission count is read
 * from the catalogue the API seeds from, and this script rewrites the markdown's
 * figures from those sources before rendering. Running it without a test run
 * fails with an instruction rather than a stale number.
 *
 * The date in the header is measured the same way, from the commit the report
 * describes: it used to be typed, and it read "December 5" for weeks while the
 * report was bumped around it. It follows the code commit rather than the clock
 * on purpose — `npm run verify` and CI both rebuild this report and fail when
 * the rebuild differs, so a date that moved with the calendar would redden a
 * run for no change at all. The hash beside the branch name is that same commit,
 * so the whole header is derived and a bump needs no edit by hand.
 *
 * The rendering — parser, HTML, text and the print path — lives in
 * `scripts/lib/markdown-doc.mjs`, shared with `build-doc-pdf.mjs` so a second
 * document cannot drift from this one in how it is laid out.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  TEXT_WIDTH,
  assertNothingLost,
  findConverter,
  parse,
  renderHtml,
  renderText,
  writePdf,
} from './lib/markdown-doc.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const reportDir = join(root, 'docs/reports');
const markdownPath = join(reportDir, 'PROJECT_STATUS_TILL_NOW.md');
const htmlPath = join(reportDir, 'PROJECT_STATUS_TILL_NOW.html');
const textPath = join(reportDir, 'PROJECT_STATUS_TILL_NOW.txt');
const pdfPath = join(reportDir, 'PROJECT_STATUS_TILL_NOW.pdf');

const TITLE = 'Networth Matrimony - Project Status Report';

/** The workspaces whose tests the report counts, in the order it names them. */
const WORKSPACES = [
  { label: 'API', dir: 'apps/api' },
  { label: 'Admin', dir: 'apps/admin' },
  { label: 'Shared', dir: 'packages/shared' },
  { label: 'Mobile', dir: 'apps/mobile' },
];

/** Jest's machine-readable result, written by each workspace's `npm test`. */
const RESULTS_FILE = '.jest-results.json';

// ---------------------------------------------------------------------------
// Measured facts
// ---------------------------------------------------------------------------

/**
 * One workspace's test totals, from the JSON its own run wrote.
 *
 * Missing results fail rather than guessing: a report that quietly kept last
 * week's number is exactly what this replaced, and the message says what to run.
 */
function readResults({ label, dir }) {
  const path = join(root, dir, RESULTS_FILE);
  if (!existsSync(path)) {
    throw new Error(
      `No test results in ${dir}/${RESULTS_FILE}. The report's counts are measured, not typed: ` +
        'run `npm test` first (`npm run verify` runs the tests before this script).',
    );
  }
  const results = JSON.parse(readFileSync(path, 'utf8'));
  if (!Number.isInteger(results.numTotalTests) || !Number.isInteger(results.numTotalTestSuites)) {
    throw new Error(`${dir}/${RESULTS_FILE} does not look like a Jest result summary.`);
  }
  return { label, tests: results.numTotalTests, suites: results.numTotalTestSuites };
}

/**
 * The commit the report describes, read from git rather than typed — and it has
 * to be a commit that changed code.
 *
 * A short hash is exactly the kind of fact that goes stale, and this one did:
 * the report kept naming a commit from weeks earlier while the tree moved on.
 * Then it went stale the other way. The cell is the code being described, not
 * the commit that carries the description, so the docs-only bump that updates
 * this report moved HEAD onto a commit that described itself — and HEAD was all
 * this script read. Hence `--commit <sha>` where HEAD is the report by
 * definition, and a refusal anywhere else. `--last-code` is the same request
 * for a run that means "whatever code this tree contains" rather than a named
 * commit, which is what `verify` is: it builds the report from the checkout.
 *
 * The refusal is about not guessing which commit that was; `--last-code` asks.
 */
function currentCommit() {
  const wantsLastCode = process.argv.includes('--last-code');
  if (wantsLastCode && process.argv.includes('--commit')) {
    throw new Error(
      'Pass `--commit <sha>` or `--last-code`, not both: they name different commits, ' +
        'and which one the report gets must not depend on the order they were typed.',
    );
  }

  if (wantsLastCode) {
    const last = lastCodeCommit();
    if (last === null) {
      throw new Error(
        'No commit in this history changes code, so there is no code commit to name.',
      );
    }
    return last;
  }

  const flag = process.argv.indexOf('--commit');
  const requested = flag === -1 ? 'HEAD' : (process.argv[flag + 1] ?? '');
  if (requested === '' || requested.startsWith('--')) {
    throw new Error('--commit needs a commit: `npm run report:build -- --commit <sha>`.');
  }

  const sha = resolveCommit(requested);
  if (changesCode(sha)) return sha;

  // A commit that changed nothing outside `docs/` is the report describing
  // itself. Refusing is the point: a cell naming a docs commit looked exactly
  // like one naming code, which is how it stayed wrong.
  const last = lastCodeCommit();
  throw new Error(
    `${requested === 'HEAD' ? 'HEAD' : `\`${requested}\``} (${sha}) changes nothing outside ` +
      'docs/, so it is the commit that carries the report, not the code it describes. ' +
      (last === null
        ? 'No commit in this history changes code, which cannot be right.'
        : `Name the code commit: \`npm run report:build -- --commit ${last}\`, or pass ` +
          '`--last-code` to describe the newest code in this tree.'),
  );
}

/** The short hash the report shows, for any revision git accepts. */
function resolveCommit(revision) {
  try {
    return execFileSync('git', ['rev-parse', '--short', '--verify', `${revision}^{commit}`], {
      cwd: root,
      encoding: 'utf8',
    }).trim();
  } catch {
    throw new Error(`Cannot resolve \`${revision}\` to a commit in this repository.`);
  }
}

/**
 * The date the header carries: the described commit's own committer date.
 *
 * `%cs` gives `YYYY-MM-DD` in the committer's own offset, which needs no locale
 * or timezone handling to turn into the report's "December 5, 2026" — a date
 * formatted from the clock would disagree with itself between two people's
 * machines, and a date formatted from a JS `Date` would drift by a day for a
 * push made either side of midnight.
 */
function reportDate(sha) {
  const months = [
    'January',
    'February',
    'March',
    'April',
    'May',
    'June',
    'July',
    'August',
    'September',
    'October',
    'November',
    'December',
  ];

  const short = execFileSync('git', ['show', '--no-patch', '--format=%cs', sha], {
    cwd: root,
    encoding: 'utf8',
  }).trim();
  const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(short);
  if (parts === null) {
    throw new Error(`Git returned \`${short}\` for the date of ${sha}, which is not a date.`);
  }
  const [, year, month, day] = parts;
  return `${months[Number(month) - 1]} ${Number(day)}, ${year}`;
}

/**
 * Whether a commit changed anything outside `docs/`.
 *
 * Measured against the first parent, because a merge commit lists no paths of
 * its own: reading that as "not code" would refuse every merge that brings code
 * in.
 */
function changesCode(sha) {
  return execFileSync('git', ['show', '--first-parent', '--name-only', '--format=', sha], {
    cwd: root,
    encoding: 'utf8',
  })
    .split('\n')
    .map((path) => path.trim())
    .filter(Boolean)
    .some((path) => !path.startsWith('docs/'));
}

/**
 * The last commit that changed code, so the refusal can name one.
 *
 * One `git log` names every commit together with the paths it changed,
 * instead of asking git about each of a fixed number of recent commits: after
 * a long run of docs-only pushes, a limit would report that there is no code
 * commit at all. The record separator keeps the hash apart from the paths,
 * which can contain anything.
 */
function lastCodeCommit() {
  const log = execFileSync('git', ['log', '--format=%x00%h', '--name-only', '--no-renames'], {
    cwd: root,
    encoding: 'utf8',
  });

  for (const record of log.split('\u0000')) {
    const [sha, ...paths] = record
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
    if (!sha) continue;
    // A merge commit lists no paths of its own, so read it the same way
    // `changesCode` does rather than calling it not code.
    const changes =
      paths.length === 0 ? changesCode(sha) : paths.some((p) => !p.startsWith('docs/'));
    if (changes) return sha;
  }
  return null;
}

/**
 * How many permission keys exist, read from the catalogue itself.
 *
 * The API seeds the `Permission` table from `ADMIN_PERMISSIONS` and guards are
 * limited to those keys, so this file is the authority on the number. Counting
 * lines inside the object literal is enough — a key that stopped matching the
 * pattern would fail the catalogue's own tests first.
 */
function permissionKeyCount() {
  const path = join(root, 'packages/shared/src/contracts/admin.ts');
  const source = readFileSync(path, 'utf8');
  const start = source.indexOf('export const ADMIN_PERMISSIONS = {');
  const end = source.indexOf('} as const satisfies', start);
  if (start === -1 || end === -1) {
    throw new Error('Could not find the ADMIN_PERMISSIONS catalogue in packages/shared.');
  }
  const keys = source.slice(start, end).match(/^ {2}'[a-z_]+:[a-z_]+': \{$/gm) ?? [];
  if (keys.length === 0) throw new Error('The permission catalogue reported no keys.');
  return keys.length;
}

function measure() {
  const workspaces = WORKSPACES.map(readResults);
  const sum = (key) => workspaces.reduce((total, workspace) => total + workspace[key], 0);

  const commit = currentCommit();

  return {
    tests: sum('tests'),
    suites: sum('suites'),
    permissionKeys: permissionKeyCount(),
    commit,
    date: reportDate(commit),
    testsBreakdown: workspaces.map((workspace) => `${workspace.tests} ${workspace.label}`),
    suitesBreakdown: workspaces.map((workspace) => `${workspace.suites} ${workspace.label}`),
    counts: workspaces,
  };
}

/**
 * Writes the measured figures into the markdown, which stays the source of truth
 * for everything else.
 *
 * The replacements are anchored rather than free-form: a rewording that loses the
 * phrase fails the build instead of leaving a hand-typed number behind. The table
 * is re-rendered whole, with columns padded to their widest cell, which is how
 * Prettier lays it out — so committing the rewritten markdown does not trip the
 * formatter.
 */
function syncFacts(markdown, metrics) {
  // A Windows checkout can hand us CRLF (Prettier is told to keep whichever
  // endings a file already has), and a trailing `\r` would stop every line
  // pattern here from matching. Split on the file's own ending and put it back
  // the same way, so syncing the figures does not rewrite the line endings.
  const eol = markdown.includes('\r\n') ? '\r\n' : '\n';

  const testsCell = `${metrics.tests} (${metrics.testsBreakdown.join(' + ')})`;
  const suitesCell = `${metrics.suites} (${metrics.suitesBreakdown.join(' + ')})`;

  const lines = markdown.split(eol);
  const headerAt = lines.findIndex((line) => /^\| Metric\s+\| Value\s+\|$/.test(line));
  if (headerAt === -1) throw new Error('Could not find the Key Metrics table');

  let endAt = headerAt;
  while (endAt < lines.length && lines[endAt].startsWith('|')) endAt += 1;

  const rows = lines.slice(headerAt, endAt).map((line) =>
    line
      .trim()
      .replace(/^\||\|$/g, '')
      .split('|')
      .map((cell) => cell.trim()),
  );
  if (rows.length < 3) throw new Error('The Key Metrics table has no rows to update');

  const measured = new Map([
    ['Automated Tests', testsCell],
    ['Test Suites', suitesCell],
    ['Admin Permission Keys', String(metrics.permissionKeys)],
    ['Current Commit', metrics.commit],
  ]);
  const data = rows.slice(2).map(([key, value]) => [key, measured.get(key) ?? value]);
  const width = (column) => Math.max(...[rows[0], ...data].map((row) => row[column].length));
  const widths = [width(0), width(1)];
  const render = (row) => `| ${row[0].padEnd(widths[0])} | ${row[1].padEnd(widths[1])} |`;

  lines.splice(
    headerAt,
    endAt - headerAt,
    render(rows[0]),
    `| ${'-'.repeat(widths[0])} | ${'-'.repeat(widths[1])} |`,
    ...data.map(render),
  );

  let synced = lines.join(eol);

  const dateLine = /\*\*Report Date:\*\* [^|\r\n]*\|/;
  if (!dateLine.test(synced)) {
    throw new Error('Could not find the report date in the header line');
  }
  synced = synced.replace(dateLine, `**Report Date:** ${metrics.date} |`);

  // The branch keeps its own name — the report can be cut from a branch that is
  // not main — but the hash is the described commit, so it cannot disagree with
  // the Current Commit cell or need fixing by hand after every rebuild.
  const branchLine = /\*\*Branch:\*\* (\S+) \([0-9a-f]{7,40}\)/;
  if (!branchLine.test(synced)) {
    throw new Error('Could not find the branch and commit in the header line');
  }
  synced = synced.replace(branchLine, (_, branch) => `**Branch:** ${branch} (${metrics.commit})`);

  const sentence = /All gates are green with \d+ automated tests passing\./;
  if (!sentence.test(synced)) {
    throw new Error('Could not find the sentence that states the automated test count');
  }
  synced = synced.replace(
    sentence,
    `All gates are green with ${metrics.tests} automated tests passing.`,
  );

  const qa = /^- Tests: \d+ passed \(.*\)$/m;
  if (!qa.test(synced)) throw new Error('Could not find the QA "Tests:" line');
  // `1189 passed (773 API + ...)`: the count leads and the breakdown follows, so
  // it cannot simply reuse the table's cell.
  synced = synced.replace(
    qa,
    `- Tests: ${metrics.tests} passed (${metrics.testsBreakdown.join(' + ')})`,
  );

  return synced;
}

// ---------------------------------------------------------------------------
// Output
// ---------------------------------------------------------------------------

const metrics = measure();

const original = readFileSync(markdownPath, 'utf8').replace(/^\uFEFF/, '');
const markdown = syncFacts(original, metrics);
if (markdown !== original) {
  writeFileSync(markdownPath, markdown, 'utf8');
  console.log('Recorded the measured counts in the markdown.');
}

const blocks = parse(markdown);
const { html, counts } = renderHtml(blocks, { title: TITLE });
const text = renderText(blocks);
assertNothingLost(markdown, html, text, blocks);

writeFileSync(htmlPath, html, 'utf8');
writeFileSync(textPath, text, 'utf8');
console.log(
  `Wrote the HTML and text copies: ${counts.heading} headings, ${counts.item} items, ${counts.row} table rows, wrapped to ${TEXT_WIDTH} columns.`,
);
console.log(
  `Measured ${metrics.tests} tests in ${metrics.suites} suites (${metrics.counts
    .map((workspace) => `${workspace.label} ${workspace.tests}/${workspace.suites}`)
    .join(', ')}), ${metrics.permissionKeys} permission keys.`,
);

const converter = findConverter();
if (converter === null) {
  console.log(
    'PDF skipped: no pandoc, wkhtmltopdf or Chromium browser found. The .pdf beside the other copies is stale until one is available or the HTML is printed from a browser.',
  );
} else {
  console.log(`Wrote ${writePdf(converter, { markdownPath, htmlPath, pdfPath, title: TITLE })}.`);
}
