#!/usr/bin/env node
/**
 * Checks that every document under `docs/` renders through the PDF pipeline.
 *
 *   node scripts/check-docs-render.mjs
 *   npm run docs:check
 *
 * `build-doc-pdf.mjs` only sees the document it is handed, so a markdown
 * construct the subset does not support stays invisible until the day somebody
 * prints that document — which is how both store documents reached a client
 * review with no PDF at all. This renders every file in the tree, in the same
 * way the build does, so the failure lands on the commit that caused it.
 *
 * The assertions are the renderer's own (`assertNothingLost`) plus the two
 * things a successful build does not prove: that a fenced block is reproduced
 * byte for byte, and that every table cell reaches the HTML. A cell lost in
 * wrapping and a store description with a changed character both look fine to a
 * heading count.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { assertNothingLost, parse, renderHtml, renderText } from './lib/markdown-doc.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const docsRoot = join(root, 'docs');

function markdownFiles(directory) {
  return readdirSync(directory, { withFileTypes: true })
    .flatMap((entry) => {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) return markdownFiles(path);
      return entry.isFile() && entry.name.toLowerCase().endsWith('.md') ? [path] : [];
    })
    .sort();
}

/** Drops the inline marks a renderer consumes, so cells can be compared with text. */
const plain = (text) => text.replace(/`([^`]+)`/g, '$1').replace(/\*\*([^*]+)\*\*/g, '$1');

const unescapeHtml = (text) =>
  text.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

/**
 * The document's text as a reader sees it in the HTML, with tags removed.
 * Block ends become a space so two cells cannot run into one word, but inline
 * tags disappear without one: `(or <code>1</code>)` reads "(or 1)", not "(or 1 )".
 */
function htmlText(html) {
  const body = html.slice(html.indexOf('<body>'));
  const spaced = body.replace(/<\/(?:td|th|tr|li|p|h[1-3])>/g, ' ');
  return unescapeHtml(spaced.replace(/<[^>]+>/g, ''));
}

const collapse = (text) => text.replace(/\s+/g, ' ').trim();

function checkOne(path) {
  const markdown = readFileSync(path, 'utf8').replace(/^\uFEFF/, '');
  const blocks = parse(markdown);
  const { html } = renderHtml(blocks, { title: 'check' });
  const text = renderText(blocks);
  assertNothingLost(markdown, html, text, blocks);

  const body = html.slice(html.indexOf('<body>'));
  const problems = [];

  // A fenced block is quoted material — a store description, a command somebody
  // will paste — so it has to come out exactly as it went in.
  const preBlocks = [...body.matchAll(/<pre class="code"[^>]*>([\s\S]*?)<\/pre>/g)].map((match) =>
    unescapeHtml(match[1]),
  );
  for (const block of blocks.filter((each) => each.type === 'code')) {
    const expected = block.lines.join('\n');
    if (!preBlocks.includes(expected)) {
      problems.push('a fenced block was altered or dropped in the HTML');
      break;
    }
  }

  // Every cell has to be visible somewhere. Counting rows catches a lost row,
  // not a cell that wrapping or escaping swallowed.
  const visible = collapse(htmlText(html));
  for (const table of blocks.filter((each) => each.type === 'table')) {
    for (const cell of [table.header, ...table.rows].flat()) {
      if (!visible.includes(collapse(plain(cell)))) {
        problems.push(`a table cell is missing from the HTML: "${cell.slice(0, 60)}"`);
        break;
      }
    }
  }

  const h1 = blocks.filter((each) => each.type === 'heading' && each.level === 1).length;
  if (h1 !== 1) {
    problems.push(`has ${h1} level-1 headings, so its printed title is the filename`);
  }

  return { blocks, html, problems };
}

const files = markdownFiles(docsRoot);
if (files.length === 0) {
  console.error('No markdown found under docs/, so this check proved nothing.');
  process.exit(1);
}

let failed = 0;
for (const file of files) {
  const name = relative(root, file).split('\\').join('/');
  try {
    const { blocks, problems } = checkOne(file);
    if (problems.length > 0) {
      failed += 1;
      console.log(`FAIL ${name}`);
      for (const problem of problems) console.log(`     ${problem}`);
    } else {
      const rows = blocks
        .filter((each) => each.type === 'table')
        .reduce((total, table) => total + table.rows.length + 1, 0);
      console.log(`ok   ${name} (${blocks.length} blocks, ${rows} table rows)`);
    }
  } catch (error) {
    failed += 1;
    console.log(`FAIL ${name}: ${error.message}`);
  }
}

const passed = files.length - failed;
console.log(`\n${passed}/${files.length} documents render.`);
if (failed > 0) {
  console.error(
    `${failed} document(s) cannot be printed. Either use a construct the subset supports ` +
      '(see scripts/lib/markdown-doc.mjs) or add it to the renderer.',
  );
}
process.exit(failed === 0 ? 0 : 1);
