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
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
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

/**
 * How long a browser gets to print the PDF.
 *
 * The print is watched for the file, not for the process, because on Windows
 * `msedge.exe` starts the real browser as a separate process and returns at once
 * with status 0. Measured here: it returns in about 50 ms and the PDF appears a
 * second later. So a run that trusted the exit status failed on a print that was
 * still working, and one that checked `existsSync` at that moment passed on last
 * week's PDF. This is long enough for a first launch, which builds a fresh
 * profile, and short enough that a print that never finishes is reported instead
 * of blocking the shell.
 */
const PDF_TIMEOUT_MS = 30_000;

/** How often the print is asked whether the file has appeared. */
const PDF_POLL_MS = 100;

/**
 * The least time a probe in the converter pass is worth starting with.
 *
 * A probe started with a few milliseconds left is killed before it can answer,
 * and it only delays the report that says there is no converter. Node's
 * `timeout` is also not that fine — a child given 1 ms finished normally — so a
 * sliver of time is no time at all.
 */
const MIN_PROBE_MS = 250;

/** Every converter the build might use, in the order worth trying. */
const CONVERTERS = ['pandoc', 'wkhtmltopdf', ...BROWSER_CANDIDATES];

/**
 * The engines pandoc prints through, in the order worth trying.
 *
 * pandoc has no printer of its own: it writes an intermediate file and asks one
 * of these for the PDF, `pdflatex` by default. Without one it parses the whole
 * document and then stops with "'pdflatex' not found", so it is not a converter
 * on such a machine and the next candidate has to be tried instead.
 */
const PDF_ENGINES = [
  'pdflatex',
  'lualatex',
  'xelatex',
  'latexmk',
  'tectonic',
  'wkhtmltopdf',
  'weasyprint',
];

/**
 * The message a converter gets when it runs past the deadline.
 *
 * One wording for every converter, because the reader's problem is the same:
 * something they cannot see is still running and the build will not wait.
 */
function deadlineMessage(command, timeoutMs) {
  return (
    `${basename(command)} was still running after ${timeoutMs / 1000}s, so it was killed. ` +
    'The build does not wait on a converter that never finishes: free it, or print the HTML from ' +
    'a browser by hand.'
  );
}

function isPathLike(command) {
  return command.includes('/') || command.includes('\\');
}

/**
 * Whether a probe has to be started through a shell.
 *
 * Only a bare name does: on Windows `pandoc` may be a `.cmd` shim, which needs
 * one. A full path is started directly, because cmd.exe splits at the space in
 * `C:\Program Files\...` and the converter then never runs — measured with
 * `node.exe` under `C:\Program Files\nodejs`, which the shell turned into
 * "'C:\\Program' is not recognized".
 *
 * Only the probe uses this. A probe passes one fixed argument, `--version`; the
 * printer passes a document path and a title, and those contain spaces, which a
 * shell would split. See `runDirectPrinter`.
 */
function needsShell(command) {
  return process.platform === 'win32' && !isPathLike(command);
}

/**
 * Whether a converter answers `--version` before the time it is given.
 *
 * The probe is the first thing the build runs, so a converter that hangs there
 * stops the build before the PDF step is reached. One that does not answer in
 * time counts as absent, and the caller decides whether another candidate still
 * has time.
 */
function answersVersion(command, timeLeftMs) {
  const probe = spawnSync(command, ['--version'], {
    stdio: 'ignore',
    shell: needsShell(command),
    timeout: timeLeftMs,
    killSignal: 'SIGKILL',
  });
  return probe.status === 0;
}

/**
 * The first converter that answers, or null.
 *
 * One deadline covers the whole pass, not one per candidate. Each probe can
 * spend its whole wait on a converter that never answers, and there are five
 * candidates, so a per-candidate limit let a bad machine hold the build for
 * minutes before the PDF step was even reached. Here the time is measured from
 * the start of the pass, each probe gets what is left of it, and a pass with no
 * answer left stops: the build then says there is no converter rather than
 * waiting on the rest.
 */
/**
 * The first command in the list that answers `--version` before the deadline.
 *
 * The caller's deadline is passed in, not a timeout, so a list of several
 * candidates shares the one wait rather than starting a fresh one for each.
 */
function firstAnswering(commands, deadline) {
  for (const command of commands) {
    const timeLeftMs = deadline - Date.now();
    if (timeLeftMs < MIN_PROBE_MS) return null;
    if (answersVersion(command, timeLeftMs)) return command;
  }
  return null;
}

/**
 * The PDF engine pandoc can use, or null when it has none.
 *
 * `writePdf` names the engine it finds on pandoc's command line: pandoc's own
 * default is `pdflatex`, and a machine with only `tectonic` would otherwise be
 * refused a converter it can actually use.
 */
export function findPdfEngine({ timeoutMs = PDF_TIMEOUT_MS, engines = PDF_ENGINES } = {}) {
  return firstAnswering(engines, Date.now() + timeoutMs);
}

/** Whether a converter is pandoc, whatever path or suffix it was given with. */
function isPandoc(command) {
  return (
    basename(command)
      .toLowerCase()
      .replace(/\.exe$/, '') === 'pandoc'
  );
}

export function findConverter({
  timeoutMs = PDF_TIMEOUT_MS,
  commands = CONVERTERS,
  engines = PDF_ENGINES,
} = {}) {
  const deadline = Date.now() + timeoutMs;
  for (const command of commands) {
    if (isPathLike(command)) {
      if (existsSync(command)) return command;
      continue;
    }
    const timeLeftMs = deadline - Date.now();
    if (timeLeftMs < MIN_PROBE_MS) return null;
    if (!answersVersion(command, timeLeftMs)) continue;
    // pandoc answers `--version` on a machine with no PDF engine, and then fails
    // once it has parsed the document. That is not a converter this build can
    // use, so it is passed over here rather than at the end of the print.
    if (isPandoc(command) && firstAnswering(engines, deadline) === null) continue;
    return command;
  }
  return null;
}

/** A synchronous pause, so the wait below needs no timer and no async plumbing. */
function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Whether the file is a whole PDF rather than one still being written.
 *
 * A PDF starts with `%PDF-` and ends with `%%EOF`, so an empty file, a file of
 * someone else's bytes and a truncated one are all rejected. `%%EOF` is looked
 * for near the end rather than exactly at it, because a writer may follow it
 * with a newline.
 */
function isWholePdf(path) {
  let size;
  try {
    size = statSync(path).size;
  } catch {
    return false;
  }
  if (size < 1000) return false;
  const bytes = readFileSync(path);
  if (!bytes.subarray(0, 5).toString('latin1').startsWith('%PDF-')) return false;
  return bytes
    .subarray(Math.max(0, size - 1024))
    .toString('latin1')
    .includes('%%EOF');
}

/**
 * Waits until a detached printer has written a whole PDF, or the deadline passes.
 *
 * Returns false rather than throwing, so the caller can decide what a missing
 * PDF means: for the browser it is a failure to report, and the message it
 * writes is the one that says why.
 */
export function waitForPdf(path, { timeoutMs = PDF_TIMEOUT_MS, pollMs = PDF_POLL_MS } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (isWholePdf(path)) return true;
    const left = deadline - Date.now();
    if (left <= 0) return false;
    sleepSync(Math.min(pollMs, left));
  }
}

/**
 * Stops the browser processes that were started with one print profile.
 *
 * Only used when a print times out. The profile directory is unique to that one
 * print, so the processes found by it are the ones this run started — never a
 * browser the user has open, which has its own profile. Best effort: a machine
 * without PowerShell reports nothing and the error still explains the failure.
 */
function stopPrintersUsing(profile) {
  if (process.platform !== 'win32') {
    spawnSync('pkill', ['-f', profile], { stdio: 'ignore' });
    return [];
  }
  // A browser name is required as well as the profile: the query's own command
  // line, and the shell that called this, hold that path too, and killing either
  // would stop the build to stop a browser. The path holds no quote, so it can go
  // inside the single-quoted pattern.
  const query = spawnSync(
    'powershell',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      "Get-CimInstance Win32_Process | Where-Object { $_.Name -in @('msedge.exe', 'chrome.exe', " +
        "'chromium.exe') -and $_.CommandLine -like '*" +
        `${profile}*' } | ForEach-Object { $_.ProcessId }`,
    ],
    { encoding: 'utf8' },
  );
  const pids = (query.stdout ?? '')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => /^\d+$/.test(line));
  for (const pid of pids) spawnSync('taskkill', ['/F', '/PID', pid], { stdio: 'ignore' });
  return pids;
}

/**
 * Removes one print's profile, stopping the processes that hold it first.
 *
 * The browser leaves a crash reporter running after the print, and its files keep
 * the directory from being deleted: the fast path below is enough when it has
 * already gone, and otherwise it is stopped and the delete retried. A profile
 * that still will not go is left for the temp cleaner, which is harmless because
 * the next print gets a different one.
 */
function removeProfile(profile) {
  try {
    rmSync(profile, { recursive: true, force: true, maxRetries: 3 });
    return;
  } catch {
    // Something from the print is still running.
  }
  stopPrintersUsing(profile);
  try {
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch {
    // Left behind; it cannot affect a later print.
  }
}

/**
 * Runs pandoc or wkhtmltopdf, which write the file themselves and exit when done.
 *
 * Their exit status does mean something, unlike the browser's, so it is checked.
 * The deadline is the same one a browser print gets: a converter waiting for a
 * lock, a licence prompt or a font cache blocks the build just as well as a
 * browser that hangs, and the last PDF is deleted first so an old file cannot
 * pass for this run's output.
 */
export function runDirectPrinter(name, args, { pdfPath, timeoutMs = PDF_TIMEOUT_MS }) {
  rmSync(pdfPath, { force: true });
  // No shell, even for a bare name: the arguments carry the document path and
  // the title, and cmd.exe splits them at their spaces. Measured with pandoc:
  // through a shell the title "Networth Matrimony - Store Submission
  // Requirements" arrived as five arguments and pandoc refused to run, while the
  // same command started directly printed the PDF. Node finds `pandoc` on PATH
  // without a shell, because it is an .exe.
  const result = spawnSync(name, args, {
    stdio: 'inherit',
    timeout: timeoutMs,
    killSignal: 'SIGKILL',
  });
  if (result.error?.code === 'ETIMEDOUT') throw new Error(deadlineMessage(name, timeoutMs));
  if (result.error) {
    throw new Error(`${basename(name)} could not be started: ${result.error.message}`);
  }
  if (result.status !== 0) throw new Error(`${basename(name)} failed to produce the PDF`);
  if (!isWholePdf(pdfPath)) {
    throw new Error(`${basename(name)} exited 0 but ${pdfPath} is not a whole PDF`);
  }
  return pdfPath;
}

/**
 * Runs a printer and returns its PDF path, or throws saying what went wrong.
 *
 * The exit status is not trusted: Chromium on Windows returns 0 before the print
 * starts, so the file is what is watched. The PDF is deleted before the run, so
 * the file this waits for cannot be the one from the last build, and the child
 * gets no inherited pipes — a browser that outlives the run would otherwise keep
 * the caller's output open and make the shell wait with nothing to show.
 */
export function runPrinter(command, args, { pdfPath, timeoutMs = PDF_TIMEOUT_MS, profile }) {
  rmSync(pdfPath, { force: true });
  const result = spawnSync(command, args, {
    stdio: 'ignore',
    timeout: timeoutMs,
    killSignal: 'SIGKILL',
  });
  if (result.error && result.error.code !== 'ETIMEDOUT') {
    throw new Error(`${basename(command)} could not be started: ${result.error.message}`);
  }
  if (waitForPdf(pdfPath, { timeoutMs })) return pdfPath;

  const stopped = profile ? stopPrintersUsing(profile) : [];
  throw new Error(
    `${basename(command)} printed no PDF at ${pdfPath} within ${timeoutMs / 1000}s` +
      (result.error?.code === 'ETIMEDOUT' ? ' (the process was killed at the deadline)' : '') +
      '. ' +
      'On Windows the browser launcher exits at once and prints in a background process, so this ' +
      'waits for the file; a print with no file means the browser could not start its profile. ' +
      (stopped.length > 0 ? `Stopped the ${stopped.length} process(es) this print started. ` : '') +
      'Run again; if it repeats, print the HTML from a browser by hand.',
  );
}

/**
 * Writes `pdfPath` from the rendered HTML.
 *
 * A Chromium browser prints the HTML it is handed, so the PDF carries the same
 * A4 stylesheet the printed copy always did. Each print gets its own throwaway
 * profile: a shared one is what left a browser and a half-written profile behind
 * in the temp directory, and the next run then either hung or handed its work to
 * that leftover and wrote nothing. `shell` stays off so a path containing spaces
 * is passed through intact.
 */
export function writePdf(command, { markdownPath, htmlPath, pdfPath, title }) {
  if (command === 'pandoc') {
    const engine = findPdfEngine();
    if (engine === null) {
      throw new Error(
        'pandoc cannot print without a PDF engine: none of ' +
          `${PDF_ENGINES.join(', ')} answers. Install one, or remove pandoc from PATH so a ` +
          'browser prints the HTML.',
      );
    }
    return runDirectPrinter(
      'pandoc',
      [markdownPath, '-o', pdfPath, `--pdf-engine=${engine}`, '--metadata', `title=${title}`],
      { pdfPath },
    );
  }

  if (command === 'wkhtmltopdf') {
    return runDirectPrinter('wkhtmltopdf', ['--print-media-type', htmlPath, pdfPath], { pdfPath });
  }

  const profile = mkdtempSync(join(tmpdir(), 'matrimony-pdf-'));
  try {
    return runPrinter(
      command,
      [
        '--headless=new',
        '--disable-gpu',
        '--no-pdf-header-footer',
        `--user-data-dir=${profile}`,
        `--print-to-pdf=${pdfPath}`,
        pathToFileURL(htmlPath).href,
      ],
      { pdfPath, profile },
    );
  } finally {
    removeProfile(profile);
  }
}
