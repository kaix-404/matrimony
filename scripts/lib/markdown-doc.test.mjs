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
import { join } from 'node:path';
import { after, test } from 'node:test';

import { runPrinter, waitForPdf } from './markdown-doc.mjs';

const workspace = mkdtempSync(join(tmpdir(), 'markdown-doc-test-'));
after(() => rmSync(workspace, { recursive: true, force: true }));

let counter = 0;
const pdfPathFor = () => join(workspace, `doc-${(counter += 1)}.pdf`);

/** A whole PDF, small enough to write in a test and real enough to pass the check. */
const PDF_BODY = `%PDF-1.4\n1 0 obj\n${'x'.repeat(1200)}\n%%EOF\n`;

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
