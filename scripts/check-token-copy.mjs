#!/usr/bin/env node
/**
 * Checks that every note describing the access token's life states the
 * lifetime `JWT_ACCESS_TTL` sets.
 *
 *   node scripts/check-token-copy.mjs
 *   npm run token-copy:check
 *
 * Documents and comments say the access token lives "15 minutes", which is
 * the default of `JWT_ACCESS_TTL` (`'15m'`) in
 * `apps/api/src/config/env.ts`. Nothing compares the two: move the default,
 * and the dashboard's gate, the mobile retry and the notes all still promise
 * a quarter of an hour — so a token that actually lasts longer is thrown away
 * by clients that think it has expired, and one that lasts less reaches the
 * screen as a failed action.
 *
 * This scans the comments in the code and the paragraphs under `docs/`, and
 * fails unless a sentence that names `JWT_ACCESS_TTL` or says how long an
 * access token lives states the derived figure — "15 minutes", "15-minute"
 * or "15m", depending on the unit. Sentences about other tokens are left
 * alone; the refresh token's own figure is not this guard's business.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, extname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const envPath = join(root, 'apps/api/src/config/env.ts');

const SKIPPED_DIRECTORIES = new Set([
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

const SCANNED_EXTENSIONS = new Set([
  '.cjs',
  '.js',
  '.jsx',
  '.mjs',
  '.prisma',
  '.sql',
  '.ts',
  '.tsx',
  '.yaml',
  '.yml',
]);

const env = readFileSync(envPath, 'utf8');

/** The duration `JWT_ACCESS_TTL` defaults to, or null when it is unreadable. */
function defaultValue() {
  const match = env.match(/JWT_ACCESS_TTL:\s*z\.string\(\)\.default\('([^']+)'\)/);
  return match ? match[1] : null;
}

/** The ways a note may write a duration: "15 minutes", "15-minute", "15m". */
function formsOf(value) {
  const parsed = value.match(/^(\d+)([smhd])$/);
  if (!parsed) return null;

  const amount = Number(parsed[1]);
  const unit = { s: 'second', m: 'minute', h: 'hour', d: 'day' }[parsed[2]];
  const plural = amount === 1 ? '' : 's';
  return [`${amount} ${unit}${plural}`, `${amount}-${unit}`, `${amount}${parsed[2]}`];
}

const value = defaultValue();
const forms = value === null ? null : formsOf(value);

if (forms === null) {
  console.error(
    `could not read JWT_ACCESS_TTL's default from ${relative(root, envPath)} ` +
      'as a duration such as "15m", so this check proved nothing.',
  );
  process.exit(1);
}

const NUMBER =
  '\\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|' +
  'thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|' +
  'thirty|forty|fifty|sixty|seventy|eighty|ninety';
const DURATION_SOURCE = `\\b(?:${NUMBER})(?:-|\\s)*(?:seconds?|minutes?|hours?|days?)\\b|\\b\\d+[smhd]\\b`;

/**
 * Whether the sentence itself says how long an access token lives — "lives 15
 * minutes", "stays valid for up to 15 minutes", "a 15-minute access token" —
 * as opposed to using the token next to a duration that belongs to something
 * else, such as a 60-second clock skew or the refresh token's 30 days. That
 * second kind of sentence is not a claim about the token's life at all.
 */
const LIFETIME = new RegExp(
  `access tokens?(?:\\s+can)?[^.]{0,40}?` +
    `(?:lives?|lasts?|expires?|stays? valid|valid for|outlives?|is replaced|is refreshed)` +
    `[^.]{0,40}?(?:${DURATION_SOURCE})` +
    `|(?:${DURATION_SOURCE})\\s+access tokens?`,
  'i',
);

/** A clause is the unit of a claim: `and`, `but`, a semicolon or a dash end it. */
function sentencesOf(text) {
  return text
    .replace(/[—–]/g, '. ')
    .replace(/;/g, '. ')
    .replace(/\s+(?:and|but)\s+/gi, '. ')
    .replace(/\s+/g, ' ')
    .split(/(?<=[.!?])\s+/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence.length > 0);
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

/** A markdown paragraph, joined so a wrapped sentence is still one sentence. */
function markdownParagraphs(content) {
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

function unitsFor(content, path) {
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

function* filesIn(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRECTORIES.has(entry.name)) yield* filesIn(path);
      continue;
    }
    if (!entry.isFile()) continue;

    const name = relative(root, path).split('\\').join('/');
    const isDocument = name.startsWith('docs/') && name.endsWith('.md');
    if (
      isDocument ||
      entry.name === '.env.example' ||
      SCANNED_EXTENSIONS.has(extname(entry.name))
    ) {
      yield path;
    }
  }
}

const files = [...filesIn(root)].sort();
if (files.length === 0) {
  console.error('No comments or documents found, so this check proved nothing.');
  process.exit(1);
}

const failures = [];
let guarded = 0;
let scanned = 0;

const selfPath = fileURLToPath(import.meta.url);

for (const path of files) {
  // This check's own explanation names the setting to say what it does.
  if (path === selfPath) continue;
  const name = relative(root, path).split('\\').join('/');
  const content = readFileSync(path, 'utf8');

  let anywhere = false;
  for (const unit of unitsFor(content, path)) {
    for (const sentence of sentencesOf(unit.text)) {
      const names = sentence.includes('JWT_ACCESS_TTL');
      if (!names && !LIFETIME.test(sentence)) continue;

      guarded += 1;
      anywhere = true;

      if (!forms.some((form) => sentence.includes(form))) {
        failures.push({ name, line: unit.line, sentence });
      }
    }
  }
  if (anywhere) scanned += 1;
}

if (guarded === 0) {
  console.error(
    'No sentence ties the access token to a lifetime, so this check proved ' +
      'nothing; the notes that used to say "15 minutes" may have been deleted.',
  );
  process.exit(1);
}

if (failures.length === 0) {
  console.log(
    `ok   ${guarded} sentences in ${scanned} files keep the access token at ` +
      `${forms[0]}, as JWT_ACCESS_TTL's default of ${value} makes.`,
  );
  process.exit(0);
}

for (const failure of failures) {
  const sentence =
    failure.sentence.length > 160 ? `${failure.sentence.slice(0, 157)}...` : failure.sentence;
  console.log(`FAIL ${failure.name}:${failure.line}`);
  console.log(`     does not say ${forms.map((form) => `"${form}"`).join(', ')}: "${sentence}"`);
}

console.error(
  `\n${failures.length} sentence(s) name JWT_ACCESS_TTL or an access token's ` +
    `lifetime without stating ${forms[0]}. JWT_ACCESS_TTL defaults to ` +
    `${value}; change the sentence with the setting.`,
);
process.exit(1);
