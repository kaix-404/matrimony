/**
 * Tests for the PDF step, driven by real processes and real files.
 *
 * The bug these exist for: `msedge.exe` on Windows returns status 0 in about
 * 50 ms and prints in a detached process, so a PDF step that trusted the exit
 * status either failed on a print still in progress or accepted the previous
 * build's PDF, and with inherited pipes the detached browser kept the caller's
 * output open so the shell waited with nothing to show. Nothing here is mocked:
 * every test uses a child process this file starts, and the files it writes.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, delimiter, join } from 'node:path';
import { after, test } from 'node:test';

import { findConverter, runDirectPrinter, runPrinter, waitForPdf } from './markdown-doc.mjs';

const workspace = mkdtempSync(join(tmpdir(), 'markdown-doc-test-'));
after(() => rmSync(workspace, { recursive: true, force: true }));

let counter = 0;
const pdfPathFor = () => join(workspace, `doc-${(counter += 1)}.pdf`);

/** A whole PDF, small enough to write in a test and real enough to pass the check. */
const PDF_BODY = `%PDF-1.4\n1 0 obj\n${'x'.repeat(1200)}\n%%EOF\n`;

/**
 * A real child process, run as a converter would be.
 *
 * A file rather than `-e`, because on Windows the direct-printer path goes
 * through a shell and a script with spaces in it would be split by it.
 */
function child(name, source) {
  const path = join(workspace, name);
  writeFileSync(path, source, 'utf8');
  return path;
}

const writesPdf = (path) =>
  `require('node:fs').writeFileSync(${JSON.stringify(path)}, ${JSON.stringify(PDF_BODY)});`;

/** A child process that writes the PDF after a delay, like a detached browser. */
const printerThatWrites = (path, delayMs) => [
  '-e',
  `setTimeout(() => require('node:fs').writeFileSync(${JSON.stringify(path)}, ${JSON.stringify(
    PDF_BODY,
  )}), ${delayMs})`,
];

test('waits for a PDF that is already whole', () => {
  const pdfPath = pdfPathFor();
  writeFileSync(pdfPath, PDF_BODY);

  const startedAt = Date.now();
  assert.equal(waitForPdf(pdfPath), true);
  assert.ok(Date.now() - startedAt < 1000, 'it should not wait for a file that is there');
});

test('returns the PDF a printer writes after it has exited', () => {
  const pdfPath = pdfPathFor();

  // The child exits at once and the file appears later: the launcher and the
  // print are two processes, which is what the old exit-status check got wrong.
  const printed = runPrinter(process.execPath, printerThatWrites(pdfPath, 200), {
    pdfPath,
    timeoutMs: 10_000,
  });

  assert.equal(printed, pdfPath);
  assert.equal(readFileSync(pdfPath, 'utf8'), PDF_BODY);
});

test('fails at the deadline, naming the file, when no PDF arrives', () => {
  const pdfPath = pdfPathFor();
  const startedAt = Date.now();

  assert.throws(
    () => runPrinter(process.execPath, ['-e', '0'], { pdfPath, timeoutMs: 400 }),
    (error) => {
      assert.match(error.message, /printed no PDF at .*doc-\d+\.pdf within 0\.4s/);
      assert.match(error.message, /waits for the file/);
      return true;
    },
  );

  const elapsed = Date.now() - startedAt;
  assert.ok(elapsed >= 350, `it gave up after ${elapsed}ms, before its deadline`);
  assert.ok(elapsed < 5000, `it blocked for ${elapsed}ms, which is not failing at the deadline`);
});

test('does not accept the PDF from the last build', () => {
  const pdfPath = pdfPathFor();
  writeFileSync(pdfPath, PDF_BODY);

  assert.throws(() => runPrinter(process.execPath, ['-e', '0'], { pdfPath, timeoutMs: 300 }));
  assert.throws(() => readFileSync(pdfPath), 'the old PDF should have been removed first');
});

test('a file that is not a PDF is not the print', () => {
  const pdfPath = pdfPathFor();
  writeFileSync(pdfPath, 'not a pdf, just some text');

  assert.equal(waitForPdf(pdfPath, { timeoutMs: 300 }), false);
});

test('a PDF cut short is not the print', () => {
  const pdfPath = pdfPathFor();
  writeFileSync(pdfPath, `%PDF-1.4\n1 0 obj\n${'x'.repeat(1200)}\n`);

  assert.equal(waitForPdf(pdfPath, { timeoutMs: 300 }), false);
});

test('reports a printer that cannot be started', () => {
  const pdfPath = pdfPathFor();

  assert.throws(
    () => runPrinter(join(workspace, 'no-such-printer.exe'), [], { pdfPath, timeoutMs: 300 }),
    /no-such-printer\.exe could not be started/,
  );
});

// ---------------------------------------------------------------------------
// pandoc and wkhtmltopdf: direct children that write the file themselves
// ---------------------------------------------------------------------------

test('a direct converter that writes the PDF is taken at its exit status', () => {
  const pdfPath = pdfPathFor();
  const writer = child('direct-writer.js', writesPdf(pdfPath));

  const printed = runDirectPrinter(process.execPath, [writer], { pdfPath, timeoutMs: 10_000 });

  assert.equal(printed, pdfPath);
  assert.equal(readFileSync(pdfPath, 'utf8'), PDF_BODY);
});

test('a direct converter that exits non-zero fails the build', () => {
  const pdfPath = pdfPathFor();
  const failing = child('direct-fail.js', 'process.exit(1);');

  assert.throws(
    () => runDirectPrinter(process.execPath, [failing], { pdfPath, timeoutMs: 10_000 }),
    /failed to produce the PDF/,
  );
});

test('a direct converter that hangs is killed at the deadline and says so', () => {
  const pdfPath = pdfPathFor();
  const hanging = child('direct-hang.js', 'setTimeout(() => {}, 30000);');
  const startedAt = Date.now();

  assert.throws(
    () => runDirectPrinter(process.execPath, [hanging], { pdfPath, timeoutMs: 400 }),
    (error) => {
      // The message names the converter's own executable, which for pandoc or
      // wkhtmltopdf is exactly what the reader needs. It is `node` here and
      // `node.exe` on Windows, so the name comes from the running interpreter.
      assert.ok(
        error.message.startsWith(
          `${basename(process.execPath)} was still running after 0.4s, so it was killed`,
        ),
        error.message,
      );
      return true;
    },
  );

  const elapsed = Date.now() - startedAt;
  assert.ok(elapsed >= 350, `it gave up after ${elapsed}ms, before its deadline`);
  assert.ok(elapsed < 5000, `it blocked for ${elapsed}ms, which is not a deadline`);
});

test('a direct converter gets its arguments with their spaces intact', () => {
  // The document path and the title carry spaces, and a shell would split them:
  // through cmd.exe pandoc received the title as five arguments and refused.
  const spaced = mkdtempSync(join(workspace, 'with space '));
  const pdfPath = join(spaced, 'out.pdf');
  const writer = join(spaced, 'write pdf.js');
  writeFileSync(writer, writesPdf(pdfPath), 'utf8');

  const printed = runDirectPrinter(process.execPath, [writer], { pdfPath, timeoutMs: 10_000 });

  assert.equal(printed, pdfPath);
  assert.equal(readFileSync(pdfPath, 'utf8'), PDF_BODY);
});

test('a direct converter that writes nothing readable fails the build', () => {
  const pdfPath = pdfPathFor();
  const scribbler = child(
    'direct-scribble.js',
    `require('node:fs').writeFileSync(${JSON.stringify(pdfPath)}, 'not a pdf');`,
  );

  assert.throws(
    () => runDirectPrinter(process.execPath, [scribbler], { pdfPath, timeoutMs: 10_000 }),
    /is not a whole PDF/,
  );
});

// ---------------------------------------------------------------------------
// The probe that decides which converter to use
// ---------------------------------------------------------------------------

test('the probe accepts a command that answers --version', () => {
  assert.equal(findConverter({ commands: [process.execPath] }), process.execPath);
});

test('the probe skips a path that is not there and reports no converter', () => {
  assert.equal(findConverter({ commands: [join(workspace, 'missing-converter.exe')] }), null);
  assert.equal(findConverter({ commands: [] }), null);
});

test('pandoc is passed over when no PDF engine answers', () => {
  // A stand-in for pandoc: it answers --version, as the real one does on a
  // machine with no PDF engine, and cannot print anything.
  const dir = mkdtempSync(join(workspace, 'engines-'));
  const name = process.platform === 'win32' ? 'pandoc.cmd' : 'pandoc';
  writeFileSync(
    join(dir, name),
    process.platform === 'win32' ? '@exit /b 0\r\n' : '#!/bin/sh\nexit 0\n',
    { mode: 0o755 },
  );
  const originalPath = process.env.PATH;
  process.env.PATH = `${dir}${delimiter}${originalPath}`;
  try {
    // No engine: pandoc would fail after reading the whole document, so the next
    // candidate is used instead.
    assert.equal(
      findConverter({ commands: ['pandoc', process.execPath], engines: [] }),
      process.execPath,
    );
    // With an engine that answers, pandoc is a usable converter again.
    assert.equal(
      findConverter({ commands: ['pandoc', process.execPath], engines: [process.execPath] }),
      'pandoc',
    );
  } finally {
    process.env.PATH = originalPath;
  }
});

test('one deadline covers the whole probe pass, not each candidate', () => {
  // A real, silent converter on PATH: it never answers, so it can only end by
  // being killed. On Windows the shell is how a bare name is run at all.
  const dir = mkdtempSync(join(workspace, 'probe-'));
  const name = process.platform === 'win32' ? 'slow-probe.cmd' : 'slow-probe';
  writeFileSync(
    join(dir, name),
    process.platform === 'win32' ? '@ping -n 6 127.0.0.1 >nul\r\n' : '#!/bin/sh\nsleep 30\n',
    { mode: 0o755 },
  );
  const originalPath = process.env.PATH;
  process.env.PATH = `${dir}${delimiter}${originalPath}`;
  const startedAt = Date.now();
  let found;
  try {
    // Two silent candidates. Under one deadline the first spends it and the
    // second is never started; with a limit each, the second would spend another
    // full 400 ms, which is the wait this test exists to prevent.
    found = findConverter({ commands: ['slow-probe', 'slow-probe'], timeoutMs: 400 });
  } finally {
    process.env.PATH = originalPath;
  }

  assert.equal(found, null);
  const elapsed = Date.now() - startedAt;
  assert.ok(elapsed >= 350, `it gave up after ${elapsed}ms, before its deadline`);
  assert.ok(elapsed < 700, `it waited ${elapsed}ms, so each candidate got its own deadline`);
});
