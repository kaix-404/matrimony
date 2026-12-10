import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test, { describe } from 'node:test';
import { fileURLToPath } from 'node:url';

import { formatReportDate, syncFacts } from './report-facts.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const fixture = (name) => readFileSync(join(here, '__fixtures__', name), 'utf8');

/** The report's one-line header, where the date, branch and checkout are named. */
const headerLine = (markdown) =>
  markdown.split(/\r?\n/).find((line) => line.startsWith('**Report Date:**')) ?? '';

const metrics = JSON.parse(fixture('metrics.json'));
const before = fixture('report.before.md');
const after = fixture('report.after.md');

describe('formatReportDate', () => {
  test('writes the month in full and drops the leading zero', () => {
    assert.equal(formatReportDate('2026-12-07'), 'December 7, 2026');
  });

  test('covers both ends of the month table', () => {
    assert.equal(formatReportDate('2026-01-01'), 'January 1, 2026');
    assert.equal(formatReportDate('2026-12-31'), 'December 31, 2026');
  });

  test('refuses a month that does not exist', () => {
    assert.throws(() => formatReportDate('2026-13-07'), /month 13, which does not exist/);
    assert.throws(() => formatReportDate('2026-00-07'), /month 00, which does not exist/);
  });

  test('refuses a day that does not exist', () => {
    assert.throws(() => formatReportDate('2026-12-00'), /day 00, which does not exist/);
    assert.throws(() => formatReportDate('2026-12-32'), /day 32, which does not exist/);
  });

  test('refuses anything that is not a date', () => {
    assert.throws(() => formatReportDate('not-a-date'), /is not a YYYY-MM-DD date/);
    assert.throws(() => formatReportDate('2026-12-07T00:00:00Z'), /is not a YYYY-MM-DD date/);
  });
});

describe('syncFacts', () => {
  test('rewrites every measured figure in the fixture', () => {
    assert.equal(syncFacts(before, metrics), after);
  });

  test('changes nothing when run again over its own output', () => {
    assert.equal(syncFacts(after, metrics), after);
  });

  test('keeps CRLF endings when the file arrives that way', () => {
    const crlfBefore = before.replace(/\n/g, '\r\n');
    const output = syncFacts(crlfBefore, metrics);

    assert.equal(output, after.replace(/\n/g, '\r\n'));
    // Every newline is part of a CRLF pair: a bare \n would show up here.
    assert.doesNotMatch(output.replace(/\r\n/g, ''), /\n/);
  });

  // The date line may name a checkout, and a Windows checkout names it with a
  // backslash. The LaTeX engine reads `\example` as a command and stops with
  // "Undefined control sequence", so pandoc could not print the report while the
  // browser printed the same markdown. The header is made safe here, on every
  // build, so a path typed by hand cannot reach the printer unescaped.
  test('wraps a raw Windows path in the header in a code span', () => {
    assert.match(before, /\*\*Repository:\*\* D:\\example/, 'the fixture must start raw');

    const synced = syncFacts(before, metrics);

    assert.match(synced, /\*\*Repository:\*\* `D:\\example`/);
    // The hazard itself: a backslash outside a code span starts a command.
    assert.doesNotMatch(
      headerLine(synced).replace(/`[^`]*`/g, ''),
      /\\/,
      'a backslash outside a code span reaches LaTeX as a command',
    );
  });

  test('refuses when the Key Metrics table is not there', () => {
    const broken = before.replace('| Metric', '| Measure');
    assert.throws(() => syncFacts(broken, metrics), /Could not find the Key Metrics table/);
  });

  test('refuses when the metrics table has only a header and a separator', () => {
    const broken = before.replace(
      /^\| Automated Tests.*\n\| Test Suites.*\n\| Admin Permission Keys.*\n\| Current Commit.*\n\| Status.*\n/m,
      '',
    );
    assert.throws(() => syncFacts(broken, metrics), /has no rows to update/);
  });

  test('refuses when the header has no report date', () => {
    const broken = before.replace('**Report Date:**', '**Dated:**');
    assert.throws(
      () => syncFacts(broken, metrics),
      /Could not find the report date in the header line/,
    );
  });

  test('refuses when the branch has no hash to replace', () => {
    const broken = before.replace('main (abc1234)', 'main');
    assert.throws(
      () => syncFacts(broken, metrics),
      /Could not find the branch and commit in the header line/,
    );
  });

  test('refuses when the executive summary sentence is reworded', () => {
    const broken = before.replace(
      'All gates are green with 1 automated tests passing.',
      'Gates are green.',
    );
    assert.throws(
      () => syncFacts(broken, metrics),
      /Could not find the sentence that states the automated test count/,
    );
  });

  test('refuses when the QA test line is missing', () => {
    const broken = before.replace('- Tests: 1 passed (1 API)', '- Tests: one passed');
    assert.throws(() => syncFacts(broken, metrics), /Could not find the QA "Tests:" line/);
  });
});

describe('the committed report', () => {
  const reportPath = join(here, '../../docs/reports/PROJECT_STATUS_TILL_NOW.md');

  test('still carries every anchor the builder rewrites', (t) => {
    if (!existsSync(reportPath)) {
      // Reporting rather than skipping silently: a missing report is a real
      // problem, and `npm run format:check` never notices an absence.
      t.diagnostic(`no report at ${reportPath}`);
    }
    const markdown = readFileSync(reportPath, 'utf8');

    // Throws by name if a heading, the date line, the branch line, the summary
    // sentence or the QA line was reworded out from under the builder — which is
    // the failure this file exists to catch before CI does.
    const synced = syncFacts(markdown, metrics);

    assert.match(
      synced,
      /^\*\*Report Date:\*\* December 7, 2026 \| \*\*Branch:\*\* main \(1a2b3c4\)/m,
    );
    assert.match(synced, /All gates are green with 1600 automated tests passing\./);

    // The printed copy goes through LaTeX, where a bare backslash starts a
    // command: the repository path has to stay inside a code span.
    assert.doesNotMatch(
      headerLine(synced).replace(/`[^`]*`/g, ''),
      /\\/,
      'the committed header holds a backslash outside a code span',
    );
  });

  // Prettier aligns table columns, so a row that is one character too wide is
  // reformatted and `format:check` reddens a run that changed nothing. This is
  // the check that the rewrite keeps every row the same width.
  test('leaves the committed metrics table evenly padded', () => {
    const synced = syncFacts(readFileSync(reportPath, 'utf8'), metrics);
    const lines = synced.split('\n');
    const start = lines.findIndex((line) => line.startsWith('| Metric'));
    const table = [];
    for (let i = start; i < lines.length && lines[i].startsWith('|'); i += 1) table.push(lines[i]);

    assert.equal(table.length, 7);
    assert.equal(new Set(table.map((line) => line.length)).size, 1, 'rows differ in width');
    assert.ok(table.some((line) => line.startsWith('| Automated Tests')));
  });
});
