/**
 * The report check's pure half: what `--check` prints, and whether it fails.
 *
 * `npm run report:check` measures the report's figures and compares them with
 * the committed markdown without writing anything. That decision used to sit at
 * the bottom of `build-status-report.mjs`, behind git reads, `.jest-results.json`
 * reads and the whole rendering path, so the only way to see it was to run the
 * build against the real repository — which is exactly what a check must not
 * depend on. Here it takes the two documents and a place to write, and returns
 * the exit code the CLI assigns.
 *
 * The lines are the point. A bare "the report is stale" leaves the reader to
 * rebuild and diff it themselves, so each difference is named by line number,
 * with what the file says and what it should say.
 */

/** How many differing lines are shown before the rest are summarised. */
export const MAX_DIFFERENCES = 20;

/**
 * Where the committed report and the measured one part company, line by line.
 *
 * The cap is there because a report built from a different commit differs on
 * nearly every line, and an unbounded list buries the message it belongs to.
 */
export function differences(current, expected, limit = MAX_DIFFERENCES) {
  const before = current.split('\n');
  const after = expected.split('\n');
  const lines = [];
  for (let index = 0; index < Math.max(before.length, after.length); index += 1) {
    if (before[index] === after[index]) continue;
    if (lines.length >= limit) {
      lines.push('  ...more differences not shown.');
      break;
    }
    if (before[index] !== undefined) lines.push(`  line ${index + 1} says: ${before[index]}`);
    if (after[index] !== undefined) lines.push(`  line ${index + 1} should say: ${after[index]}`);
  }
  return lines;
}

/**
 * Compares the committed report with the one a build would write.
 *
 * Returns 0 when they are the same and 1 when they are not, so the caller can
 * hand the result straight to `process.exitCode` — a check that only printed
 * would pass every run that ignored its output.
 *
 * `write` is passed in rather than reaching for `console`, so a test can read
 * both streams instead of asserting on the terminal.
 */
export function checkReport({ current, expected, summary, write }) {
  if (current === expected) {
    write.out(`The report is current: ${summary}`);
    return 0;
  }

  write.err(`The report is stale. Measured: ${summary}`);
  for (const line of differences(current, expected)) write.err(line);
  write.err(
    'Run `npm run report:build -- --last-code` and commit the result, or the report no ' +
      'longer describes this tree.',
  );
  return 1;
}
