#!/usr/bin/env node
/**
 * Checks that every document describing a code's life states the lifetimes the
 * API enforces.
 *
 *   node scripts/check-email-copy.mjs
 *   npm run email-copy:check
 *
 * The email says the code lives "5 minutes" and that another can be asked for
 * after "60 seconds", and the review notes say a code expires in "5 minutes";
 * both figures are settings, `OTP_TTL_SECONDS` and
 * `OTP_RESEND_COOLDOWN_SECONDS`. Nothing keeps the two in step. Move a
 * default, forget a document, and MSG91 delivers a message that says the code
 * lives ten minutes while the API retires it at five — the member waits, the
 * code is gone, and the screen blames the code. The body cannot read the
 * setting when it is sent, either, because MSG91 delivers an approved template
 * rather than free text.
 *
 * This reads the defaults in `apps/api/src/config/env.ts`, turns them into the
 * words a document should use, and fails unless the email's body and every
 * paragraph in either document that names a setting states that setting's
 * figure and no other. `docs:check` proves the documents print; this proves
 * they tell the truth.
 */
import { readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const envPath = join(root, 'apps/api/src/config/env.ts');

/** Documents that say how long a code lives; only the email has a body. */
const documents = [
  { name: 'docs/ops/email-otp-template.md', body: true },
  { name: 'docs/ops/review-account.md', body: false },
];

const env = readFileSync(envPath, 'utf8');

/** The zod default of `name`, or null when the line is not shaped as expected. */
function defaultValue(name) {
  const pattern = new RegExp(
    `\\b${name}:\\s*int\\(\\s*\\d+\\s*,\\s*[\\d_]+\\s*\\)\\s*\\.default\\(\\s*([\\d_]+)\\s*\\)`,
  );
  const match = env.match(pattern);
  return match ? Number(match[1].replace(/_/g, '')) : null;
}

const ttl = defaultValue('OTP_TTL_SECONDS');
const cooldown = defaultValue('OTP_RESEND_COOLDOWN_SECONDS');

if (ttl === null || cooldown === null) {
  console.error(
    `could not read OTP_TTL_SECONDS and OTP_RESEND_COOLDOWN_SECONDS from ` +
      `${relative(root, envPath)}, so this check proved nothing.`,
  );
  process.exit(1);
}

/** 300 reads as "5 minutes"; 60 and 90 read as "60 seconds" and "90 seconds". */
function duration(seconds) {
  return seconds < 120 || seconds % 60 !== 0 ? `${seconds} seconds` : `${seconds / 60} minutes`;
}

const ttlText = duration(ttl);
const cooldownText = duration(cooldown);
const stanza = [
  { name: 'OTP_TTL_SECONDS', seconds: ttl, text: ttlText },
  { name: 'OTP_RESEND_COOLDOWN_SECONDS', seconds: cooldown, text: cooldownText },
];

/** The document's paragraphs, each joined from its wrapped lines. */
function paragraphsOf(text) {
  const paragraphs = [];
  let current = null;
  text.split('\n').forEach((line, index) => {
    if (line.trim() === '') {
      current = null;
      return;
    }
    if (current === null) {
      current = { line: index + 1, text: '' };
      paragraphs.push(current);
    }
    current.text += (current.text ? ' ' : '') + line.trim();
  });
  return paragraphs;
}

/** The fenced body under "## 3. Body", with the line its contents start on. */
function bodyBlock(text) {
  const heading = text.indexOf('## 3. Body');
  if (heading === -1) return null;
  const open = text.indexOf('```', heading);
  if (open === -1) return null;
  const close = text.indexOf('```', open + 3);
  if (close === -1) return null;
  return {
    line: text.slice(0, open).split('\n').length,
    text: text.slice(open + 3, close),
  };
}

const durations = /\b\d+ (?:seconds?|minutes?)\b/g;
const failures = [];
const passed = [];

for (const document of documents) {
  const doc = readFileSync(join(root, document.name), 'utf8');
  const before = failures.length;
  const fail = (line, problem) => failures.push({ name: document.name, line, problem });

  if (document.body) {
    const body = bodyBlock(doc);
    if (body === null) {
      fail(1, 'the body is not a fenced block under "## 3. Body"');
    } else {
      for (const setting of stanza) {
        if (!body.text.includes(setting.text)) {
          fail(
            body.line,
            `the body does not say "${setting.text}", which ` +
              `${setting.name}'s default of ${setting.seconds} makes`,
          );
        }
      }
    }
  }

  let tied = 0;
  for (const paragraph of paragraphsOf(doc)) {
    const named = stanza.filter((setting) => paragraph.text.includes(setting.name));
    if (named.length === 0) continue;
    tied += 1;

    const missing = named.filter((setting) => !paragraph.text.includes(setting.text));
    if (missing.length > 0) {
      fail(
        paragraph.line,
        `a note tied to ${named.map((setting) => setting.name).join(' and ')} ` +
          `must state ${missing.map((setting) => `"${setting.text}"`).join(' and ')}`,
      );
      continue;
    }

    for (const literal of paragraph.text.match(durations) ?? []) {
      if (!stanza.some((setting) => setting.text === literal)) {
        fail(paragraph.line, `a note tied to the settings still says "${literal}"`);
      }
    }
  }

  if (tied === 0) {
    fail(
      1,
      'no note ties a figure to OTP_TTL_SECONDS or OTP_RESEND_COOLDOWN_SECONDS, ' +
        'so this check proved nothing',
    );
  }

  if (failures.length === before) {
    passed.push(
      `ok   ${document.name} states ${ttlText} and ${cooldownText}, as ` +
        `${ttl}s and ${cooldown}s enforce.`,
    );
  }
}

if (failures.length === 0) {
  for (const line of passed) console.log(line);
  process.exit(0);
}

for (const failure of failures) {
  console.log(`FAIL ${failure.name}:${failure.line}`);
  console.log(`     ${failure.problem}`);
}

console.error(
  `\n${failures.length} statement(s) in the OTP documents do not match ` +
    `OTP_TTL_SECONDS (${ttl}s) and OTP_RESEND_COOLDOWN_SECONDS (${cooldown}s). ` +
    'They say how long a code lives and how soon another can be asked for; ' +
    'change them with the setting.',
);
process.exit(1);
