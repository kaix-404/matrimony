/*
 * Runs a workspace's tests and keeps everything they printed.
 *
 * Jest writes its machine-readable result to `.jest-results.json` and nothing
 * else, so a run's console output lived only in the terminal: piping it
 * through `tail` threw away the failing test's name, and the next run
 * overwrote the result file, leaving the failure unattributable. This keeps
 * the whole output in `.jest-run.log` for the last run, and copies it to
 * `.jest-failure.log` when the run fails, so a later green run cannot erase
 * the one run that failed.
 *
 * A workspace's `test` script runs this from its own directory, so Jest and
 * the two logs are resolved there and any arguments are passed straight to
 * Jest:
 *
 *   "test": "node ../../scripts/run-tests-with-log.mjs --passWithNoTests ..."
 *
 * The exit code is Jest's. When the caller stops reading its output early
 * (`| tail`), the write fails with EPIPE; that is the caller's choice, not a
 * reason to lose the run, so it is ignored rather than thrown.
 */
import { spawn } from 'node:child_process';
import { copyFileSync, createWriteStream, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const RUN_LOG = '.jest-run.log';
const FAILURE_LOG = '.jest-failure.log';

const cwd = process.cwd();
const require = createRequire(join(cwd, 'package.json'));
const jestBin = join(dirname(require.resolve('jest/package.json')), 'bin', 'jest.js');

/** A closed pipe is the caller's decision; anything else is a real error. */
const ignoreClosedPipe = (error) => {
  if (error.code !== 'EPIPE') throw error;
};
process.stdout.on('error', ignoreClosedPipe);
process.stderr.on('error', ignoreClosedPipe);

const log = createWriteStream(join(cwd, RUN_LOG), { flags: 'w' });

const child = spawn(process.execPath, [jestBin, ...process.argv.slice(2)], {
  cwd,
  stdio: ['ignore', 'pipe', 'pipe'],
});

child.stdout.on('data', (chunk) => {
  log.write(chunk);
  process.stdout.write(chunk);
});
child.stderr.on('data', (chunk) => {
  log.write(chunk);
  process.stderr.write(chunk);
});
child.on('error', (error) => {
  log.write(`Could not start Jest: ${error.message}\n`);
  log.end();
  process.exitCode = 1;
});

child.on('close', (code) => {
  log.end(() => {
    if (code !== 0 && existsSync(join(cwd, RUN_LOG))) {
      copyFileSync(join(cwd, RUN_LOG), join(cwd, FAILURE_LOG));
      process.stderr.write(
        `\nThis run failed; its full output is in ${FAILURE_LOG} (and in ${RUN_LOG} until the next run).\n`,
      );
    }
    process.exit(code ?? 1);
  });
});
