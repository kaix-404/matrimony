/**
 * The report builder's pure half.
 *
 * `build-status-report.mjs` decides what the committed markdown says, but its
 * decisions are buried behind git reads, `.jest-results.json` reads and a PDF
 * converter, so exercising them meant running the whole build against the real
 * repository. These two functions are the part that actually rewrites the
 * document, lifted out so a fixture can prove them.
 *
 * Nothing here touches the filesystem, git or the clock.
 */

const MONTHS = [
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

/**
 * Turns git's `YYYY-MM-DD` into the header's "December 7, 2026".
 *
 * Formatted by hand rather than through `Date`: the string is already a date in
 * the committer's own offset, so parsing it into an instant and formatting it
 * back out only reintroduces the timezone question it arrived without.
 */
export function formatReportDate(short) {
  const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(short).trim());
  if (parts === null) {
    throw new Error(`\`${short}\` is not a YYYY-MM-DD date, so it cannot be the report's date.`);
  }

  const [, year, month, day] = parts;
  const name = MONTHS[Number(month) - 1];
  if (name === undefined) {
    throw new Error(`\`${short}\` names month ${month}, which does not exist.`);
  }
  if (Number(day) < 1 || Number(day) > 31) {
    throw new Error(`\`${short}\` names day ${day}, which does not exist.`);
  }

  return `${name} ${Number(day)}, ${year}`;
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
export function syncFacts(markdown, metrics) {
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

  // The header names the checkout, and a Windows checkout names it with a
  // backslash: the LaTeX engine reads `\matrimony` as a command and stops with
  // "Undefined control sequence", which broke the pandoc print of this report
  // while the browser printed it. The value is put in a code span here, on every
  // build, so a path typed by hand cannot reach the printer unescaped.
  const repositoryLine = /(\*\*Repository:\*\* )([^|\r\n]*?)(?=\s*\||\r?\n|$)/;
  if (!repositoryLine.test(synced)) {
    throw new Error('Could not find the repository in the header line');
  }
  synced = synced.replace(
    repositoryLine,
    (_, label, value) => `${label}\`${value.replace(/`/g, '').trim()}\``,
  );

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
