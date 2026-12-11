/**
 * Comment and paragraph extraction shared by the copy checks.
 *
 * `check-email-copy`, `check-token-copy` and `check-provider-roles` all read the
 * same places for the same reason: a sentence that contradicts a setting or
 * gives a supplier the wrong job reads perfectly in place, which is how it
 * survives review. A change to what counts as a unit — how a wrapped comment is
 * joined, that a table cell is its own claim, which file kinds carry comments —
 * has to reach every check at once, so it lives here.
 *
 * A unit is `{ line, text }`: the line the unit starts on, and its text with
 * wrapped lines joined so a sentence is not split by a newline.
 */
import { readdirSync } from 'node:fs';
import { extname, join, relative } from 'node:path';

import { isScannedDocument } from './commit-scope.mjs';

/** Directories that hold generated or installed output, never a note to check. */
export const SKIPPED_DIRECTORIES = new Set([
  '.git',
  '.next',
  '.expo',
  '.turbo',
  'build',
  'coverage',
  'dist',
  'dist-web',
  'generated',
  'node_modules',
  'out',
]);

/**
 * Every prose document under `root`: `docs/`, plus a README or AGENTS file
 * anywhere. The document checks all read this list, so a package README is
 * held to the same rules as a page under `docs/`.
 */
export function documentFiles(root) {
  const found = [];
  const walk = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        if (!SKIPPED_DIRECTORIES.has(entry.name)) walk(path);
        continue;
      }
      if (!entry.isFile()) continue;
      if (isScannedDocument(relative(root, path))) found.push(path);
    }
  };
  walk(root);
  return found.sort();
}

/** Every markdown file under `directory`, sorted, for the document checks. */
// Kept for a caller that wants every `.md` in one tree; `documentFiles` is the
// list the checks use, since it also reaches a package README.
export function markdownFiles(directory) {
  return readdirSync(directory, { withFileTypes: true })
    .flatMap((entry) => {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) return markdownFiles(path);
      return entry.isFile() && entry.name.toLowerCase().endsWith('.md') ? [path] : [];
    })
    .sort();
}

/** A markdown paragraph, joined so a wrapped sentence is still one sentence. */
export function markdownParagraphs(content) {
  const units = [];
  let start = null;
  let buffer = [];
  const flush = () => {
    if (start !== null) units.push({ line: start, text: buffer.join(' ') });
    start = null;
    buffer = [];
  };
  content.split('\n').forEach((text, index) => {
    if (text.trim() === '') {
      flush();
      return;
    }
    if (start === null) start = index + 1;
    buffer.push(text.trim());
  });
  flush();
  return units;
}

const lineAt = (content, index) => content.slice(0, index).split('\n').length;

/** A block comment's text, with the leading `*` of each line removed. */
function blockComments(content) {
  return [...content.matchAll(/\/\*([\s\S]*?)\*\//g)].map((match) => ({
    line: lineAt(content, match.index),
    text: match[1]
      .split('\n')
      .map((line) => line.replace(/^\s*\*?\s?/, ''))
      .join(' '),
  }));
}

/** Runs of consecutive full-line comments, so a wrapped sentence stays whole. */
function lineComments(content, marker) {
  const units = [];
  let start = null;
  let buffer = [];
  const flush = () => {
    if (start !== null) units.push({ line: start, text: buffer.join(' ') });
    start = null;
    buffer = [];
  };
  content.split('\n').forEach((text, index) => {
    const trimmed = text.trimStart();
    if (trimmed.startsWith(marker)) {
      if (start === null) start = index + 1;
      buffer.push(trimmed.slice(marker.length));
    } else {
      flush();
    }
  });
  flush();
  return units;
}

/** `//` comments, including a trailing one, without mistaking `https://`. */
function slashComments(content) {
  const units = lineComments(content, '//');
  content.split('\n').forEach((text, index) => {
    const marker = text.indexOf('//');
    if (marker > 0 && text[marker - 1] !== ':' && text.slice(0, marker).trim() !== '') {
      units.push({ line: index + 1, text: text.slice(marker + 2) });
    }
  });
  return units;
}

/** The units of one file: paragraphs in a document, comments in source. */
export function unitsFor(content, path) {
  const name = path.split(/[\\/]/).pop();
  const extension = extname(name).toLowerCase();

  if (extension === '.md') return markdownParagraphs(content);
  if (name === '.env.example' || extension === '.yml' || extension === '.yaml') {
    return lineComments(content, '#');
  }
  if (extension === '.sql') {
    return [...blockComments(content), ...lineComments(content, '--')];
  }
  return [...blockComments(content), ...slashComments(content)];
}
