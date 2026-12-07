#!/usr/bin/env node
/**
 * Installs the git hooks `simple-git-hooks` configures, except where they cannot
 * be used.
 *
 * This is the `prepare` script, so it runs on `npm install` and on CI's
 * `npm ci`. On a runner there is nothing to commit: installing a hook there only
 * adds install-time work and makes the install fail if the checkout is not a git
 * work tree (a tarball, a build context). Skipping keeps CI's install to the
 * dependencies it actually needs.
 *
 * `CI` is set by every major runner. `SKIP_INSTALL_SIMPLE_GIT_HOOKS` is the
 * package's own switch, honoured here so one variable disables both this and the
 * package's postinstall.
 */
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const skip =
  ['1', 'true'].includes(process.env.SKIP_INSTALL_SIMPLE_GIT_HOOKS ?? '') ||
  ['1', 'true'].includes(process.env.CI ?? '');

if (skip) {
  console.log('Skipping git hooks: CI or SKIP_INSTALL_SIMPLE_GIT_HOOKS is set.');
  process.exit(0);
}

// `npm install` can run from a copy with no repository (a tarball, a Docker
// build context). `simple-git-hooks` would fail there, and that failure would
// fail the install for no benefit.
try {
  execFileSync('git', ['rev-parse', '--git-dir'], { stdio: 'ignore' });
} catch {
  console.log('Skipping git hooks: not inside a git work tree.');
  process.exit(0);
}

const cli = createRequire(import.meta.url).resolve('simple-git-hooks/cli.js');
execFileSync(process.execPath, [cli], { stdio: 'inherit' });
