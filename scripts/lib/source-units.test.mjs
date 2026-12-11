/**
 * Tests for the list of documents the copy checks read.
 *
 * `email-copy:check` compares a figure with `OTP_TTL_SECONDS`, and the list it
 * reads decides what it can see. A package README left off that list means a
 * stale figure there ships, and the check still reports that it passed.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { describe, test } from 'node:test';

import { documentFiles } from './source-units.mjs';

/** Builds a tree of empty files, then returns what `documentFiles` found. */
function found(files) {
  const root = mkdtempSync(join(tmpdir(), 'source-units-'));
  for (const file of files) {
    const path = join(root, file);
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, '');
  }
  return documentFiles(root).map((path) => relative(root, path).split('\\').join('/'));
}

describe('documentFiles', () => {
  test('reads docs/ and a README or AGENTS file beside a package', () => {
    assert.deepEqual(
      found([
        'docs/ops/email-otp-template.md',
        'README.md',
        'apps/mobile/README.md',
        'apps/mobile/AGENTS.md',
        'apps/admin/README.md',
      ]),
      [
        'README.md',
        'apps/admin/README.md',
        'apps/mobile/AGENTS.md',
        'apps/mobile/README.md',
        'docs/ops/email-otp-template.md',
      ],
    );
  });

  test('leaves code, settings and other markdown out', () => {
    assert.deepEqual(
      found([
        'apps/api/src/config/env.ts',
        'apps/api/.env.example',
        'apps/api/NOTES.md',
        'package.json',
      ]),
      [],
    );
  });

  test('skips generated and installed trees, so a dependency README is not read', () => {
    assert.deepEqual(
      found([
        'node_modules/some-package/README.md',
        'apps/mobile/node_modules/some-package/README.md',
        'dist/README.md',
        'apps/api/generated/README.md',
      ]),
      [],
    );
  });
});
