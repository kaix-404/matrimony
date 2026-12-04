/**
 * Renders a markdown document to HTML, plain text and PDF.
 *
 * Lifted out of `build-status-report.mjs` when a second document needed the same
 * treatment. The subset is deliberately small and enforced: headings, paragraphs,
 * bullet lists, tables, fenced blocks and the inline marks (code, bold, italic).
 * Anything else fails the build
 * instead of shipping literal `**bold**` markers to a reader, and there is one
 * parser so two documents cannot disagree about what a table is.
 *
 * No dependencies, by intent. These documents are a handful of headings, lists
 * and tables; a markdown library would be a lockfile entry that has to keep
 * working for as long as the documents do.
 */

import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

/** Plain-text copies wrap here, which keeps them readable in an 80+ column view. */
export const TEXT_WIDTH = 96;

/**
 * A4 print styling, so the HTML and the printed PDF are the same document: the
 * page box, the sizes and the table rules all exist for the printed copy.
 */
function printHead(title) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>${title}</title>
<style>
  @page { size: A4; margin: 18mm 16mm; }
  * { box-sizing: border-box; }
  body { font-family: "Segoe UI", Arial, sans-serif; color: #1a1a1a; font-size: 11px; line-height: 1.5; margin: 0; }
  h1 { font-size: 22px; margin: 0 0 4px; color: #6b1f3a; }
  h2 { font-size: 14px; margin: 22px 0 6px; padding-bottom: 3px; border-bottom: 2px solid #6b1f3a; color: #6b1f3a; }
  h3 { font-size: 12px; margin: 14px 0 4px; color: #333; }
  .meta { color: #555; font-size: 10.5px; margin: 0 0 4px; }
  p { margin: 6px 0; }
  pre.code { background: #f7f7f7; border: 1px solid #e0e0e0; padding: 7px 10px; margin: 8px 0; font-family: Consolas, monospace; font-size: 9.5px; line-height: 1.45; white-space: pre-wrap; word-break: break-word; }
  table { border-collapse: collapse; width: 100%; margin: 8px 0; }
  th, td { border: 1px solid #d0d0d0; padding: 5px 8px; text-align: left; vertical-align: top; }
  th { background: #f3e7ec; color: #4a1528; font-weight: 600; }
  tr:nth-child(even) td { background: #fafafa; }
  ul { margin: 6px 0 6px 18px; padding: 0; }
  li { margin: 3px 0; }
  code { background: #f0f0f0; padding: 1px 4px; border-radius: 3px; font-family: Consolas, monospace; font-size: 10px; }
  .pill { display: inline-block; padding: 1px 6px; border-radius: 8px; font-size: 9.5px; font-weight: 600; }
  .done { background: #d8f0dd; color: #1d6b31; }
  .wip { background: #fdecc8; color: #8a5a00; }
  .plan { background: #e4e4e4; color: #555; }
</style>
</head>
<body>
`;
}

const isBlockStart = (line) => /^(#|\||- )/.test(line);

/**
 * Turns the markdown into blocks of plain text.
 *
 * Inline marks (`code`, **bold**, _italic_) are left in place here and handled per
 * renderer: HTML turns them into tags, text strips them. Parsing twice instead
 * would be two chances to disagree about what the document says.
 */
export function parse(markdown) {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const blocks = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (line.trim() === '') {
      i += 1;
      continue;
    }

    if (line.startsWith('#')) {
      const hashes = line.match(/^#+/)[0].length;
      if (hashes > 3) throw new Error(`Heading level ${hashes} is not styled: ${line}`);
      blocks.push({ type: 'heading', level: hashes, text: line.slice(hashes).trim() });
      i += 1;
      continue;
    }

    if (line.startsWith('```')) {
      // A fenced block is printed as it was written: no inline marks are
      // interpreted inside it, because its content is quoted material — a store
      // description, a shell command — and reformatting it would change what a
      // reader copies out.
      const language = line.slice(3).trim();
      const body = [];
      i += 1;
      while (i < lines.length && !lines[i].startsWith('```')) {
        body.push(lines[i]);
        i += 1;
      }
      if (i >= lines.length) throw new Error(`An unclosed \`\`\` fence: ${line}`);
      i += 1;
      blocks.push({ type: 'code', language, lines: body });
      continue;
    }

    if (line.startsWith('|')) {
      const rows = [];
      while (i < lines.length && lines[i].startsWith('|')) {
        rows.push(
          lines[i]
            .trim()
            .replace(/^\||\|$/g, '')
            .split('|')
            .map((cell) => cell.trim()),
        );
        i += 1;
      }
      if (rows.length < 3)
        throw new Error('A table needs a header, a separator and at least one row');
      const [header, separator, ...body] = rows;
      if (!separator.every((cell) => /^:?-+:?$/.test(cell))) {
        throw new Error(`Unrecognised table separator: ${separator.join(' | ')}`);
      }
      for (const row of [header, ...body]) {
        if (row.length !== header.length) {
          throw new Error(
            `A table row has ${row.length} cells but the header has ${header.length}`,
          );
        }
      }
      blocks.push({ type: 'table', header, rows: body });
      continue;
    }

    if (line.startsWith('- ')) {
      // A wrapped bullet is indented rather than starting a new one; joining it
      // keeps a long sentence in the item it belongs to.
      const items = [];
      while (
        i < lines.length &&
        (lines[i].startsWith('- ') || (lines[i].startsWith('  ') && lines[i].trim() !== ''))
      ) {
        if (lines[i].startsWith('- ')) {
          items.push(lines[i].slice(2).trim());
        } else {
          items[items.length - 1] += ` ${lines[i].trim()}`;
        }
        i += 1;
      }
      blocks.push({ type: 'list', items });
      continue;
    }

    // A paragraph, joined back together from its wrapped lines.
    const paragraph = [];
    while (i < lines.length && lines[i].trim() !== '' && !isBlockStart(lines[i])) {
      paragraph.push(lines[i].trim());
      i += 1;
    }
    blocks.push({ type: 'paragraph', text: paragraph.join(' ') });
  }

  if (blocks.length === 0) throw new Error('The markdown rendered nothing');
  return blocks;
}

/**
 * The emphasis patterns the renderer understands: `_text_` and `*text*`.
 *
 * A marker has to sit at a word boundary, and the content may not begin or end
 * with a space. That is what keeps an underscore inside an identifier
 * (`BILLING_PROVIDER`) and the asterisks in a glob (`*.jks`) out of this: they
 * are content, not emphasis. Single markers only, because the bold pass consumes
 * `**` first.
 */
const EMPHASIS = [
  /(?<![\w*])\*(?!\s)([^*\n]+?)(?<!\s)\*(?![\w*])/g,
  /(?<![\w_])_(?!\s)([^_\n]+?)(?<!\s)_(?![\w_])/g,
];

/**
 * Every emphasis pair the renderer should convert, counted on the markdown.
 *
 * Code spans and fenced blocks are removed first, because they are reproduced
 * verbatim and a marker inside one is a literal character. Bold is unwrapped
 * rather than dropped, so an italic nested in bold is still counted.
 */
export function emphasisPairs(markdown) {
  const prose = markdown
    .replace(/^```[\s\S]*?^```/gm, ' ')
    .replace(/`[^`\n]*`/g, ' ')
    .replace(/\*\*(?!\s)([^*\n]+?)(?<!\s)\*\*/g, ' $1 ');
  return EMPHASIS.flatMap((pattern) => [...prose.matchAll(pattern)].map((match) => match[0]));
}

/**
 * A marker left without its partner, which would print as itself.
 *
 * An underscore touching a letter on one side only, or an asterisk touching
 * one, is the signature of emphasis whose second marker is somewhere the
 * renderer cannot reach — the next block, the next cell. An underscore between
 * two letters is an identifier (`BILLING_PROVIDER`), an asterisk before a dot is
 * a glob (`*.jks`), and `**` is bold: none of those are reported.
 */
const UNPAIRED = [
  /(?<![\w*])\*(?=[A-Za-z])/g,
  /(?<=[A-Za-z])\*(?![\w*])/g,
  /(?<![\w_])_(?=[A-Za-z])/g,
  /(?<=[A-Za-z])_(?![\w_])/g,
];

export function unpairedEmphasis(text) {
  // Pairs are unwrapped first: their markers are about to become tags, so only
  // what is left after that is a marker without a partner.
  const bare = text
    .replace(/`[^`\n]*`/g, ' ')
    .replace(/\*\*(?!\s)([^*\n]+?)(?<!\s)\*\*/g, '$1')
    .replace(EMPHASIS[0], '$1')
    .replace(EMPHASIS[1], '$1');
  return UNPAIRED.flatMap((pattern) => [...bare.matchAll(pattern)].map((match) => match[0]));
}

const escapeHtml = (text) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Bold first, so an italic nested inside it is converted within the tag. */
const marksIn = (html) =>
  html
    .replace(/\*\*(?!\s)([^*\n]+?)(?<!\s)\*\*/g, '<strong>$1</strong>')
    .replace(EMPHASIS[0], '<em>$1</em>')
    .replace(EMPHASIS[1], '<em>$1</em>');

/** Drops the markers a reader never sees, in the same order as `marksIn`. */
const stripMarks = (text) =>
  text
    .replace(/\*\*(?!\s)([^*\n]+?)(?<!\s)\*\*/g, '$1')
    .replace(EMPHASIS[0], '$1')
    .replace(EMPHASIS[1], '$1');

/**
 * Hides code spans behind placeholders, so a marker inside one is never a mark
 * and bold can still match across one: `**the `key` field**` is one bold run.
 */
function maskCode(text, codes) {
  return text.replace(/`([^`]+)`/g, (_, inner) => {
    codes.push(inner);
    return `\u0000${codes.length - 1}\u0000`;
  });
}

const CODE_PLACEHOLDER = /\u0000(\d+)\u0000/g;

/** Escapes HTML, then applies the inline marks these documents use. */
function inlineHtml(text) {
  const codes = [];
  const masked = escapeHtml(maskCode(text, codes));
  return marksIn(masked).replace(
    CODE_PLACEHOLDER,
    (_, index) => `<code>${escapeHtml(codes[Number(index)])}</code>`,
  );
}

export function renderHtml(blocks, { title }) {
  const body = [];
  const counts = { heading: 0, item: 0, row: 0 };

  for (const block of blocks) {
    if (block.type === 'heading') {
      body.push(`<h${block.level}>${inlineHtml(block.text)}</h${block.level}>`);
      counts.heading += 1;
    } else if (block.type === 'table') {
      body.push(
        [
          '<table>',
          '<thead>',
          `<tr>${block.header.map((cell) => `<th>${inlineHtml(cell)}</th>`).join('')}</tr>`,
          '</thead>',
          '<tbody>',
          ...block.rows.map(
            (row) => `<tr>${row.map((cell) => `<td>${inlineHtml(cell)}</td>`).join('')}</tr>`,
          ),
          '</tbody>',
          '</table>',
        ].join('\n'),
      );
      counts.row += 1 + block.rows.length;
    } else if (block.type === 'code') {
      const escaped = block.lines
        .map((line) => line.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'))
        .join('\n');
      const language = block.language ? ` data-language="${inlineHtml(block.language)}"` : '';
      body.push(`<pre class="code"${language}>${escaped}</pre>`);
    } else if (block.type === 'list') {
      body.push(
        ['<ul>', ...block.items.map((item) => `<li>${inlineHtml(item)}</li>`), '</ul>'].join('\n'),
      );
      counts.item += block.items.length;
    } else {
      const text = inlineHtml(block.text);
      const meta = text.startsWith('<strong>Report Date:</strong>') ? ' class="meta"' : '';
      body.push(`<p${meta}>${text}</p>`);
    }
  }

  return { html: `${printHead(title)}${body.join('\n')}\n</body>\n</html>\n`, counts };
}

/** Drops the inline marks that only mean something to a renderer. */
export function inlineText(text) {
  const codes = [];
  const masked = maskCode(text, codes);
  return stripMarks(masked).replace(CODE_PLACEHOLDER, (_, index) => codes[Number(index)]);
}

/** Greedy word wrap; a word longer than the column is split rather than allowed to run on. */
function wrap(text, width) {
  const lines = [];
  let line = '';
  for (const word of text.split(/\s+/).filter(Boolean)) {
    if (word.length > width) {
      if (line !== '') {
        lines.push(line);
        line = '';
      }
      for (let at = 0; at < word.length; at += width) lines.push(word.slice(at, at + width));
      continue;
    }
    if (line === '') {
      line = word;
    } else if (`${line} ${word}`.length <= width) {
      line += ` ${word}`;
    } else {
      lines.push(line);
      line = word;
    }
  }
  if (line !== '') lines.push(line);
  return lines.length === 0 ? [''] : lines;
}

/**
 * Lays a table out as aligned columns.
 *
 * Columns are sized from their own content but capped, then every cell is wrapped
 * into the space it got: a deliverables column left at its natural width would
 * push the other three off the page.
 */
function renderTable(block) {
  const columns = block.header.length;
  const gap = '  ';
  const usable = TEXT_WIDTH - gap.length * (columns - 1);
  const minimum = 12;
  const cap = columns <= 2 ? usable : Math.max(minimum, Math.floor(usable / columns));
  const widths = block.header.map((_, column) => {
    const content = [block.header, ...block.rows]
      .map((row) => inlineText(row[column]).length)
      .concat([block.header[column].length]);
    return Math.min(Math.max(...content), cap);
  });
  // Natural widths can still add up past the line: two wide columns are each
  // capped at the whole width, so a table can be twice the page. Shrink the
  // widest column until the row fits — a wrapped cell is readable, a row running
  // past the column limit is the failure this was written to prevent.
  let excess = widths.reduce((total, width) => total + width, 0) - usable;
  while (excess > 0) {
    const widest = widths.indexOf(Math.max(...widths));
    if (widths[widest] <= minimum) break;
    const take = Math.min(
      excess,
      Math.max(1, Math.ceil(excess / columns)),
      widths[widest] - minimum,
    );
    widths[widest] -= take;
    excess -= take;
  }
  // Give unused width back to the last column rather than leaving a ragged edge.
  const spent = widths.reduce((total, width) => total + width, 0);
  if (spent < usable && columns > 1) widths[columns - 1] += usable - spent;

  const lines = [];
  for (const row of [block.header, ...block.rows]) {
    const cells = row.map((cell, column) => wrap(inlineText(cell), widths[column]));
    const height = Math.max(...cells.map((cell) => cell.length));
    for (let at = 0; at < height; at += 1) {
      const line = cells
        .map((cell, column) => (cell[at] ?? '').padEnd(widths[column]))
        .join(gap)
        .trimEnd();
      lines.push(line);
    }
  }
  return lines;
}

export function renderText(blocks) {
  const out = [];
  const blank = () => {
    if (out.length > 0 && out[out.length - 1] !== '') out.push('');
  };

  for (const block of blocks) {
    if (block.type === 'heading') {
      blank();
      const text = inlineText(block.text);
      out.push(block.level === 3 ? text : text.toUpperCase());
      out.push('');
      continue;
    }
    if (block.type === 'table') {
      blank();
      out.push(...renderTable(block));
      out.push('');
      continue;
    }
    if (block.type === 'code') {
      blank();
      for (const line of block.lines) {
        for (const wrapped of wrap(line.replace(/\s+$/, ''), TEXT_WIDTH - 2)) {
          out.push(wrapped === '' ? '' : `  ${wrapped}`);
        }
      }
      out.push('');
      continue;
    }
    if (block.type === 'list') {
      blank();
      for (const item of block.items) {
        const lines = wrap(inlineText(item), TEXT_WIDTH - 4);
        out.push(`  - ${lines[0]}`);
        for (const line of lines.slice(1)) out.push(`    ${line}`);
      }
      out.push('');
      continue;
    }
    blank();
    out.push(...wrap(inlineText(block.text), TEXT_WIDTH));
    out.push('');
  }

  while (out.length > 0 && out[out.length - 1] === '') out.pop();
  return `${out.join('\n')}\n`;
}

/**
 * The markdown is the source of truth, so a construct this renderer does not
 * understand must fail the build: rendering it as text is how a reader ends up
 * seeing markup, and dropping it is how a section silently disappears.
 */
export function assertNothingLost(markdown, html, text, blocks) {
  const headings = (level) =>
    (markdown.match(new RegExp(`^${'#'.repeat(level)} `, 'gm')) ?? []).length;
  const items = (markdown.match(/^- /gm) ?? []).length;

  const htmlCounts = {
    1: (html.match(/<h1>/g) ?? []).length,
    2: (html.match(/<h2>/g) ?? []).length,
    3: (html.match(/<h3>/g) ?? []).length,
  };
  for (const level of [1, 2, 3]) {
    if (htmlCounts[level] !== headings(level)) {
      throw new Error(
        `HTML h${level}: rendered ${htmlCounts[level]}, markdown has ${headings(level)}`,
      );
    }
  }
  const bodyHtml = html.slice(html.indexOf('<body>'));
  // Fenced blocks are quoted verbatim, so a marker inside one is content, not an
  // unrendered mark: the prose around them is what has to be clean.
  const proseHtml = bodyHtml.replace(/<pre[\s\S]*?<\/pre>/g, '');
  if ((bodyHtml.match(/<li>/g) ?? []).length !== items) {
    throw new Error('HTML list items do not match the markdown');
  }
  const fences = (markdown.match(/^```/gm) ?? []).length;
  if (fences % 2 !== 0)
    throw new Error(`An unclosed \`\`\` fence: ${fences} fences in the markdown`);
  if ((bodyHtml.match(/<pre class="code"/g) ?? []).length !== fences / 2) {
    throw new Error(
      `HTML code blocks: rendered ${(bodyHtml.match(/<pre class="code"/g) ?? []).length}, markdown has ${fences / 2}`,
    );
  }
  if (bodyHtml.includes('```')) throw new Error('Unrendered ``` fence left in the HTML');
  // Not a blanket scan for `**`: a glob such as `docs/**/*.md` is text, and
  // banning it would fail a document that prints correctly. A bold pair that
  // did not become a tag is what has to be reported.
  if (proseHtml.includes('`')) throw new Error('Unrendered ` marker left in the HTML');
  const boldLeft = proseHtml.match(/\*\*(?!\s)[^*\n]+?(?<!\s)\*\*/);
  if (boldLeft) {
    throw new Error(`Unrendered ** pair left in the HTML: ${boldLeft[0].slice(0, 40)}`);
  }
  // Every emphasis pair has to have become a tag, and none may survive as itself.
  // The count is taken per block, on the text the renderer is handed: a paragraph
  // is wrapped in the source and joined before it is printed, so counting the raw
  // markdown would miss exactly those pairs.
  const pairs = blocks.reduce((total, block) => {
    if (block.type === 'code') return total;
    const texts =
      block.type === 'table'
        ? [block.header, ...block.rows].flat()
        : block.type === 'list'
          ? block.items
          : [block.text];
    return total + texts.reduce((count, text) => count + emphasisPairs(text).length, 0);
  }, 0);
  const rendered = (proseHtml.match(/<em>/g) ?? []).length;
  const survived = emphasisPairs(proseHtml);
  const unpaired = blocks.flatMap((block) => {
    if (block.type === 'code') return [];
    const texts =
      block.type === 'table'
        ? [block.header, ...block.rows].flat()
        : block.type === 'list'
          ? block.items
          : [block.text];
    return texts.flatMap((text) => unpairedEmphasis(text));
  });
  if (rendered !== pairs || survived.length > 0) {
    throw new Error(
      `Emphasis did not render: the HTML has ${rendered} <em> for ${pairs} pair(s) in the markdown` +
        (survived.length > 0
          ? `, and ${survived.length} pair(s) survived: ${survived.slice(0, 3).join(', ')}`
          : ''),
    );
  }
  if (unpaired.length > 0) {
    throw new Error(
      `A marker has no partner and would print as itself: ${unpaired.slice(0, 3).join(', ')}`,
    );
  }
  if (bodyHtml.split('<ul>').length !== bodyHtml.split('</ul>').length) {
    throw new Error('Unbalanced list tags');
  }
  if (bodyHtml.split('<table>').length !== bodyHtml.split('</table>').length) {
    throw new Error('Unbalanced table tags');
  }

  // The text copy has no tags to count, so it is checked by its section titles:
  // every heading in the document has to appear in it.
  for (const block of blocks.filter((each) => each.type === 'heading')) {
    const expected =
      block.level === 3 ? inlineText(block.text) : inlineText(block.text).toUpperCase();
    if (!text.includes(expected)) throw new Error(`The text copy is missing "${expected}"`);
  }
  // The same pair-shaped test as the HTML: a glob in the prose is not a mark.
  if (text.includes('`')) throw new Error('Unrendered ` marker left in the text copy');
  const boldInText = text.match(/\*\*(?!\s)[^*\n]+?(?<!\s)\*\*/);
  if (boldInText) {
    throw new Error(`Unrendered ** pair left in the text copy: ${boldInText[0].slice(0, 40)}`);
  }
  if (text.includes('```')) throw new Error('Unrendered ``` fence left in the text copy');
  const overlong = text
    .split('\n')
    .map((line, index) => ({ line, number: index + 1 }))
    .filter(({ line }) => line.length > TEXT_WIDTH);
  if (overlong.length > 0) {
    throw new Error(`The text copy has ${overlong.length} line(s) over ${TEXT_WIDTH} columns`);
  }
}

/**
 * Browsers that can print the HTML to PDF, in the order worth trying.
 *
 * Absolute paths on Windows, where neither `msedge` nor `chrome` is on PATH;
 * names elsewhere, where the launcher script is what gets installed.
 */
const BROWSER_CANDIDATES =
  process.platform === 'win32'
    ? [
        'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
        'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
        'C:/Program Files/Google/Chrome/Application/chrome.exe',
        'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
      ]
    : ['google-chrome', 'chromium', 'chromium-browser', 'microsoft-edge'];

/** The throwaway profile a browser is given, so it cannot attach to a real one. */
const PDF_PROFILE_DIR = join(tmpdir(), 'matrimony-doc-pdf');

/**
 * How long a browser gets to print the PDF.
 *
 * That profile is left behind in the temp directory, and one left half-written
 * made the next run hang with no output and no exit for five minutes. A build
 * that waits forever is worse than one that fails and says what to delete.
 */
const PDF_TIMEOUT_MS = 60_000;

function isPathLike(command) {
  return command.includes('/') || command.includes('\\');
}

export function findConverter() {
  for (const command of ['pandoc', 'wkhtmltopdf', ...BROWSER_CANDIDATES]) {
    if (isPathLike(command)) {
      if (existsSync(command)) return command;
      continue;
    }
    const probe = spawnSync(command, ['--version'], {
      stdio: 'ignore',
      shell: process.platform === 'win32',
    });
    if (probe.status === 0) return command;
  }
  return null;
}

/**
 * Writes `pdfPath` from the rendered HTML.
 *
 * A Chromium browser prints the HTML it is handed, so the PDF carries the same
 * A4 stylesheet the printed copy always did. The throwaway profile stops it
 * attaching to a browser the user already has open, and `shell` stays off so a
 * path containing spaces is passed through intact.
 */
export function writePdf(command, { markdownPath, htmlPath, pdfPath, title }) {
  if (command === 'pandoc' || command === 'wkhtmltopdf') {
    const [name, ...args] =
      command === 'pandoc'
        ? ['pandoc', markdownPath, '-o', pdfPath, '--metadata', `title=${title}`]
        : ['wkhtmltopdf', '--print-media-type', htmlPath, pdfPath];
    const result = spawnSync(name, args, { stdio: 'inherit', shell: process.platform === 'win32' });
    if (result.status !== 0) throw new Error(`${command} failed to produce the PDF`);
    return pdfPath;
  }

  const result = spawnSync(
    command,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-pdf-header-footer',
      `--user-data-dir=${PDF_PROFILE_DIR}`,
      `--print-to-pdf=${pdfPath}`,
      pathToFileURL(htmlPath).href,
    ],
    { stdio: 'inherit', timeout: PDF_TIMEOUT_MS, killSignal: 'SIGKILL' },
  );
  if (result.error?.code === 'ETIMEDOUT') {
    throw new Error(
      `${command} did not finish the PDF within ${PDF_TIMEOUT_MS / 1000}s, which a stale print ` +
        `profile does: delete ${PDF_PROFILE_DIR} and run again.`,
    );
  }
  if (result.status !== 0 || !existsSync(pdfPath)) {
    throw new Error(`${command} failed to produce the PDF`);
  }
  return pdfPath;
}
