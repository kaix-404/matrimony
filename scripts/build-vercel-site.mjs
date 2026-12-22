#!/usr/bin/env node
/**
 * Assembles the static output Vercel serves for the website.
 *
 * The Render service (`landing/server.js`) reads the landing files from
 * `landing/` and the exported app from `apps/mobile/dist` and maps `/` and `/app`
 * onto them at request time. Vercel has no such server in front of the static
 * files: it serves one output directory. So this script copies both into
 * `dist/` in the layout the rewrites in `vercel.json` point at:
 *
 *   dist/index.html, privacy.html, terms.html, delete-account.html   the pages
 *   dist/app/...                                                     the Expo web export
 *   dist/healthz.json                                                `/healthz` and `/health`
 *
 * It fails the build when the export, a landing page or a bundle its entrypoint
 * names is missing. A deploy that cannot serve the site must not go out as a
 * success; on Render the same check is `/healthz` at runtime.
 *
 * `healthz.json` is written only after those checks pass. Vercel serves one
 * immutable build output, so a deployment that reaches the CDN has every file
 * it promises. A failed check is a failed build, not a 503.
 *
 * Run from the repository root after `npm run export:web -w @matrimony/mobile`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const landingDir = path.join(root, 'landing');
const exportDir = path.join(root, 'apps', 'mobile', 'dist');
const outDir = path.join(root, 'dist');

const LANDING_PAGES = ['index.html', 'privacy.html', 'terms.html', 'delete-account.html'];

/** Every distinct `/app/...` file the exported entrypoint points at. */
const ASSET_REFERENCE = /(?:src|href)="(\/app\/[^"]+)"/g;

function fail(message) {
  console.error(`build-vercel-site: ${message}`);
  process.exit(1);
}

function appAssetReferences(entryHtml) {
  const references = new Set();
  for (const match of entryHtml.matchAll(ASSET_REFERENCE)) references.add(match[1]);
  return [...references];
}

const appIndex = path.join(exportDir, 'index.html');
if (!fs.existsSync(appIndex)) {
  fail(
    `the exported app is missing: ${appIndex}\n` +
      'Build it with `npm run export:web -w @matrimony/mobile` first.',
  );
}
for (const page of LANDING_PAGES) {
  const file = path.join(landingDir, page);
  if (!fs.existsSync(file)) fail(`the landing file is missing: ${file}`);
}

const entryHtml = fs.readFileSync(appIndex, 'utf8');
const references = appAssetReferences(entryHtml);
if (references.length === 0) fail('the app entrypoint references no bundles');
for (const reference of references) {
  const file = path.resolve(exportDir, reference.replace(/^\/app\/?/, ''));
  const insideExport = file === exportDir || file.startsWith(exportDir + path.sep);
  if (!insideExport || !fs.existsSync(file)) {
    fail(`an app asset the entrypoint names is missing from the export: ${reference}`);
  }
}

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(path.join(outDir, 'app'), { recursive: true });
for (const page of LANDING_PAGES) {
  fs.copyFileSync(path.join(landingDir, page), path.join(outDir, page));
}
fs.cpSync(exportDir, path.join(outDir, 'app'), { recursive: true });

// The same payload `landing/server.js` serves from `/healthz`, minus the
// runtime failure states it cannot have once the build has passed.
const health = {
  status: 'ok',
  ok: true,
  landing: 'ok',
  delete_account: 'ok',
  privacy: 'ok',
  terms: 'ok',
  app: 'ok',
  app_assets_checked: references.length,
  problems: [],
};
fs.writeFileSync(path.join(outDir, 'healthz.json'), JSON.stringify(health, null, 2) + '\n');

console.log(
  `Vercel site output written to ${outDir}: ${LANDING_PAGES.length} landing pages, ` +
    `the app at /app (${references.length} bundle${references.length === 1 ? '' : 's'} checked) ` +
    'and healthz.json.',
);
