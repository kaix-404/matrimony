#!/usr/bin/env node
/**
 * Checks that Cashfree and Razorpay stay in their own lanes.
 *
 *   node scripts/check-provider-roles.mjs
 *   npm run providers:check
 *
 * Cashfree Secure ID performs identity verification and Razorpay takes
 * payments. They are separate accounts, so a document or a code comment that
 * gives one of them the other's job is wrong in a way that reads perfectly — it
 * is how `docs/ops/demo-profiles.md` came to point the unlock at the identity
 * supplier. This check makes that mistake fail the build instead of surviving
 * another review.
 *
 * A mention is a failure only when the same sentence assigns the other role to
 * it, so wording that contrasts the two passes: "Razorpay takes payments.
 * Cashfree verifies identity." is the wording this check wants to see the
 * documents use.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, extname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { isScannedDocument } from './lib/commit-scope.mjs';
import { unitsFor } from './lib/source-units.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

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

/** Source and configuration files whose comments are checked. */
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

const PAYMENT_WORDS =
  'payments?|checkout|orders?|charges?|refunds?|billing|invoices?|receipts?|transactions?|payouts?';
const IDENTITY_WORDS = 'identity|aadhaar|aadhar|kyc|e-?kyc';
const CONNECTORS = 'through|via|with|by|using|on|to';

/**
 * Each rule names what the sentence does wrong. The windows are deliberately
 * tight, and an identity phrase must be *connected* to the payment supplier, so
 * a comparison such as "identity verification, and Razorpay takes payments"
 * stays legal: this repository discusses both providers in one paragraph all the
 * time, and the failure this catches is a role assigned inside one sentence.
 */
const RULES = [
  {
    name: 'Cashfree is named for payments',
    patterns: [
      // a payment verb, then the identity supplier as its destination
      new RegExp(
        `\\bpay(?:s|ing|ment|ments)?\\b.{0,40}?\\b(?:${CONNECTORS})\\b.{0,20}?\\bcashfree\\b`,
        'i',
      ),
      // the identity supplier followed by a payments noun
      new RegExp(`\\bcashfree\\b.{0,40}?\\b(?:${PAYMENT_WORDS})\\b`, 'i'),
      // a payments noun connected to the identity supplier
      new RegExp(
        `\\b(?:${PAYMENT_WORDS})\\b.{0,25}?\\b(?:${CONNECTORS}|is|are)\\b.{0,15}?\\bcashfree\\b`,
        'i',
      ),
    ],
  },
  {
    name: 'Razorpay is named for identity verification',
    patterns: [
      // an identity phrase connected to the payment supplier
      new RegExp(
        `\\b(?:${IDENTITY_WORDS})\\b.{0,25}?\\b(?:${CONNECTORS}|for)\\b.{0,15}?\\brazorpay\\b`,
        'i',
      ),
      // the payment supplier directly doing or owning the identity work
      new RegExp(`\\brazorpay\\b.{0,20}?\\b(?:${IDENTITY_WORDS})\\b`, 'i'),
      // DigiLocker only counts when connected to the payment supplier, so a
      // sentence about a payment webhook and a DigiLocker callback stays legal.
      new RegExp(`\\bdigilocker\\b.{0,20}?\\b(?:${CONNECTORS})\\b.{0,15}?\\brazorpay\\b`, 'i'),
      new RegExp(
        `\\brazorpay\\b.{0,20}?\\b(?:verif(?:y|ies|ied|ication)|checks?|consent|opens?|starts?|runs?|handles?)\\b.{0,20}?\\bdigilocker\\b`,
        'i',
      ),
    ],
  },
];

/**
 * A clause is the unit of a claim: a semicolon, an em dash, a table cell, `and`
 * and `but` all separate two claims, and a wrapped line does not. Splitting on
 * `and` is what keeps "Cashfree verifies identity and Razorpay takes payments"
 * legal, since each half names its own supplier.
 */
function claims(text) {
  return text
    .replace(/\|/g, '. ')
    .replace(/[—–]/g, '. ')
    .replace(/;/g, '. ')
    .replace(/\s+(?:and|but)\s+/gi, '. ')
    .replace(/\s+/g, ' ')
    .split(/(?<=[.!?])\s+/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence.length > 0);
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
    // `docs/`, plus the READMEs and AGENTS files people read beside a package.
    const isDocument = isScannedDocument(name);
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
  console.error('No documents or comments found, so this check proved nothing.');
  process.exit(1);
}

const failures = [];
let documents = 0;
let commentFiles = 0;

for (const file of files) {
  const name = relative(root, file).split('\\').join('/');
  const content = readFileSync(file, 'utf8');
  const units = unitsFor(content, file);
  if (units.length === 0) continue;
  if (isScannedDocument(name)) documents += 1;
  else commentFiles += 1;

  for (const unit of units) {
    for (const sentence of claims(unit.text)) {
      for (const rule of RULES) {
        if (rule.patterns.some((pattern) => pattern.test(sentence))) {
          failures.push({ name, line: unit.line, rule: rule.name, sentence });
        }
      }
    }
  }
}

const seen = new Set();
const unique = failures.filter((failure) => {
  const key = `${failure.name}:${failure.line}:${failure.rule}`;
  if (seen.has(key)) return false;
  seen.add(key);
  return true;
});

if (unique.length === 0) {
  console.log(
    `ok   ${documents} documents and ${commentFiles} comment files keep Cashfree on identity and Razorpay on payments.`,
  );
  process.exit(0);
}

for (const failure of unique) {
  const sentence =
    failure.sentence.length > 160 ? `${failure.sentence.slice(0, 157)}...` : failure.sentence;
  console.log(`FAIL ${failure.name}:${failure.line}`);
  console.log(`     ${failure.rule}: "${sentence}"`);
}

console.error(
  `\n${unique.length} provider role(s) are assigned to the wrong supplier. ` +
    'Cashfree verifies identity and Razorpay takes payments; say which supplier does ' +
    "which, and keep the two out of each other's sentences.",
);
process.exit(1);
