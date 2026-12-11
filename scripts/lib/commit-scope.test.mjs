/**
 * Tests for the path rule that decides whether a commit changed code.
 *
 * `npm run report:build -- --commit <sha>` reads this rule, and the wrong answer
 * is invisible: the report either names a commit that only reworded a page, or
 * refuses a commit that shipped code. Both look like an ordinary report bump
 * until somebody reads the header.
 */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { changesCode, isDocumentation, isScannedDocument } from './commit-scope.mjs';

describe('isDocumentation', () => {
  test('counts anything under docs/ as documentation', () => {
    assert.equal(isDocumentation('docs/ops/demo-profiles.md'), true);
    assert.equal(isDocumentation('docs/reports/PROJECT_STATUS_TILL_NOW.md'), true);
  });

  test('counts a markdown file at the repository root as documentation', () => {
    // The case that forced a bump: a pointer added to README.md. AGENTS.md is
    // rewritten by tooling on its own, so it must not drag a bump with it.
    assert.equal(isDocumentation('README.md'), true);
    assert.equal(isDocumentation('AGENTS.md'), true);
  });

  test('accepts a root markdown name in any case and any separator', () => {
    assert.equal(isDocumentation('CHANGELOG.MD'), true);
    assert.equal(isDocumentation('docs\\ops\\alerting.md'), true);
    assert.equal(isDocumentation('  README.md  '), true);
  });

  test('counts a README or AGENTS file inside a package as documentation', () => {
    // The case that forced a bump: a note about JDK 17 in apps/mobile/README.md.
    // People read these files; the build never opens them.
    assert.equal(isDocumentation('apps/mobile/README.md'), true);
    assert.equal(isDocumentation('apps/api/README.md'), true);
    assert.equal(isDocumentation('apps/mobile/AGENTS.md'), true);
    assert.equal(isDocumentation('packages/shared/README.MD'), true);
    assert.equal(isDocumentation('apps\\mobile\\README.md'), true);
  });

  test('keeps other markdown inside a package as code', () => {
    // Next to that package's behaviour, so the conservative answer is code: one
    // needless bump, rather than a shipped file counted as prose.
    assert.equal(isDocumentation('packages/shared/NOTES.md'), false);
    assert.equal(isDocumentation('apps/api/docs/README.md'), true);
    assert.equal(isDocumentation('apps/api/README.txt'), false);
  });

  test('counts every other path as code', () => {
    for (const path of ['package.json', 'scripts/build-status-report.mjs', 'README', '']) {
      assert.equal(isDocumentation(path), false, path);
    }
  });
});

describe('isScannedDocument', () => {
  test('counts every document the copy checks read', () => {
    // `token-copy:check` and `providers:check` read these, so a sentence that
    // contradicts a setting cannot hide in a package README.
    assert.equal(isScannedDocument('docs/ops/demo-profiles.md'), true);
    assert.equal(isScannedDocument('README.md'), true);
    assert.equal(isScannedDocument('apps/mobile/README.md'), true);
    assert.equal(isScannedDocument('apps/mobile/AGENTS.md'), true);
  });

  test('leaves code, settings and other markdown out', () => {
    assert.equal(isScannedDocument('apps/mobile/src/lib/api.ts'), false);
    assert.equal(isScannedDocument('apps/api/.env.example'), false);
    assert.equal(isScannedDocument('packages/shared/NOTES.md'), false);
  });
});

describe('changesCode', () => {
  test('is false for a list of documentation paths', () => {
    assert.equal(changesCode(['docs/ops/alerting.md', 'README.md']), false);
  });

  test('is false for a package README alone', () => {
    assert.equal(changesCode(['apps/mobile/README.md']), false);
  });

  test('is true when any path is code', () => {
    assert.equal(changesCode(['README.md', 'scripts/build-status-report.mjs']), true);
  });

  test('is false for an empty list, so a merge reads through its parent', () => {
    assert.equal(changesCode([]), false);
  });
});
