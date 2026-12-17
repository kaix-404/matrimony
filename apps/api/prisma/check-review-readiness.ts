/**
 * Review readiness — can this environment actually serve a store reviewer?
 *
 * A reviewer enters through `docs/ops/review-account.md`: an allowlisted number
 * plus a configured code skips SMS, identity verification and the setup fee.
 * That is only half of it. Provisioning opens the bands, but discovery also
 * drops any band it cannot quote, and a band with no approved profile returns
 * nothing however open it is. A reviewer who reaches an empty feed reads it as a
 * broken app, and the review fails for a reason no error message names.
 *
 * This prints the checklist that would have caught that before submission:
 * the two settings, one current price and at least one discoverable profile per
 * band the reviewer can see, and, where the reviewer has already signed in, the
 * state provisioning left behind.
 *
 * Read-only, so it is idempotent by construction: it is safe to run any number
 * of times against production, and it writes nothing.
 *
 *   npm run review:readiness -w @matrimony/api
 *
 * Exits 0 when every check is ok (warnings do not fail), 1 otherwise, so it can
 * gate a release step.
 */

import { PrismaPg } from '@prisma/adapter-pg';
import {
  reviewAccountBands,
  reviewAccountMobiles,
  type ReviewAccountEnv,
} from '../src/auth/review-account';
import { loadRootEnv } from '../src/load-env';
import { PrismaClient } from '../src/prisma/prisma-client';

type Level = 'ok' | 'warn' | 'fail' | 'info';

interface Line {
  level: Level;
  label: string;
  detail: string;
}

const lines: Line[] = [];
let failures = 0;

function add(level: Level, label: string, detail: string): void {
  if (level === 'fail') failures += 1;
  lines.push({ level, label, detail });
}

const LABEL_WIDTH = 24;

function print(section: string): void {
  process.stdout.write(`\n${section}\n`);
  for (const line of lines) {
    process.stdout.write(
      `  ${line.level.padEnd(4)}  ${line.label.padEnd(LABEL_WIDTH)}  ${line.detail}\n`,
    );
  }
  lines.length = 0;
}

/** `98******10` — enough to tell two numbers apart, not enough to reuse. */
function maskMobile(mobile: string): string {
  if (mobile.length < 4) return '*'.repeat(mobile.length);
  return `${mobile.slice(0, 2)}${'*'.repeat(mobile.length - 4)}${mobile.slice(-2)}`;
}

/**
 * The same list `env.ts` produces from a comma-separated value: trimmed, empty
 * entries dropped. Reading `process.env` directly keeps the script runnable
 * without the whole application schema being present.
 */
function csv(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

/**
 * The one line of a driver or Prisma error worth showing: the wrapper text above
 * it names the query, which is never the news.
 */
function summarize(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const line = message
    .split('\n')
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .pop();
  return line ?? 'unknown error';
}

async function main(): Promise<number> {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    add('fail', 'DATABASE_URL', 'not set; nothing can be checked against a database');
    print('Environment');
    return 1;
  }

  const reviewEnv: ReviewAccountEnv = {
    REVIEW_ACCOUNT_MOBILES: csv(process.env.REVIEW_ACCOUNT_MOBILES),
    REVIEW_ACCOUNT_CODE: process.env.REVIEW_ACCOUNT_CODE ?? '',
    REVIEW_ACCOUNT_BANDS: csv(process.env.REVIEW_ACCOUNT_BANDS),
  };

  const mobiles = reviewAccountMobiles(reviewEnv);
  const code = reviewEnv.REVIEW_ACCOUNT_CODE ?? '';
  const bands = reviewAccountBands(reviewEnv);

  add('ok', 'DATABASE_URL', 'set');

  // -- the review path's own switch ------------------------------------------
  if (mobiles.length === 0) {
    add('fail', 'REVIEW_ACCOUNT_MOBILES', 'empty, so the review path is closed for every number');
  } else {
    const invalid = mobiles.filter((mobile) => !/^[6-9]\d{9}$/.test(mobile));
    if (invalid.length > 0) {
      add(
        'fail',
        'REVIEW_ACCOUNT_MOBILES',
        `${invalid.length} entr${invalid.length === 1 ? 'y' : 'ies'} not a 10-digit Indian mobile: ` +
          invalid
            .map((mobile) => (/\d{10}/.test(mobile) ? maskMobile(mobile) : `"${mobile}"`))
            .join(', '),
      );
    } else {
      add(
        'ok',
        'REVIEW_ACCOUNT_MOBILES',
        `${mobiles.length} number(s): ${mobiles.map(maskMobile).join(', ')}`,
      );
    }
  }

  if (code.length === 0) {
    add(
      'fail',
      'REVIEW_ACCOUNT_CODE',
      'empty, so the review path is closed even with a number listed',
    );
  } else if (!/^\d{6}$/.test(code)) {
    add(
      'fail',
      'REVIEW_ACCOUNT_CODE',
      'must be exactly 6 digits; the app code field and VerifyOtpSchema reject anything else',
    );
  } else {
    add('ok', 'REVIEW_ACCOUNT_CODE', 'set (6 digits)');
  }

  add(
    'info',
    'bands',
    csv(process.env.REVIEW_ACCOUNT_BANDS).length === 0
      ? `${bands.length} default: ${bands.join(', ')}`
      : `${bands.length} configured: ${bands.join(', ')}`,
  );
  print('Environment');

  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });

  try {
    // Unknown band keys are a configuration mistake, not a data one: they would
    // provision rows for a band no profile can ever be in.
    const known = await prisma.netWorthCategoryRef.findMany({
      where: { key: { in: bands } },
      select: { key: true, isDiscoverable: true },
    });
    const knownKeys = new Set(known.map((row) => row.key));
    const unknown = bands.filter((band) => !knownKeys.has(band));
    const undiscoverable = known.filter((row) => !row.isDiscoverable).map((row) => row.key);

    if (unknown.length > 0) {
      add('fail', 'band keys', `not in NetWorthCategoryRef: ${unknown.join(', ')}`);
    }
    if (undiscoverable.length > 0) {
      add('fail', 'band keys', `not discoverable: ${undiscoverable.join(', ')}`);
    }
    if (unknown.length === 0 && undiscoverable.length === 0) {
      add('ok', 'band keys', `${known.length} of ${bands.length} exist and are discoverable`);
    }
    print('Review access');

    // -- per band: a price and somebody to show ------------------------------
    for (const band of bands) {
      // The current price is the row the previous version closed: exactly what
      // `DiscoveryService.pricingFor` reads before dropping a band it cannot quote.
      const price = await prisma.pricingConfig.findFirst({
        where: { category: band, effectiveTo: null },
        orderBy: { effectiveFrom: 'desc' },
        select: { baseAmount: true, version: true },
      });

      if (!price) {
        add('fail', band, 'no current price; discovery drops this band entirely');
      } else if (price.baseAmount.lte(0)) {
        add(
          'fail',
          band,
          `current price v${price.version} is ${price.baseAmount.toString()}; a card cannot be quoted`,
        );
      } else {
        add('ok', band, `price v${price.version}, base ${price.baseAmount.toString()}`);
      }

      // The same predicate `DiscoveryService.candidateWhere` applies, minus the
      // viewer half: eligible, active, unbrowsable-if-paused.
      const profiles = await prisma.profile.count({
        where: {
          status: 'APPROVED',
          visibility: 'ACTIVE',
          deletedAt: null,
          user: {
            is: {
              networthCategory: band,
              status: 'ACTIVE',
              setupFeePaidAt: { not: null },
              deletedAt: null,
            },
          },
        },
      });

      if (profiles === 0) {
        add(
          'fail',
          `  ${band} profiles`,
          'no approved, active, fee-paid profile; the feed would be empty',
        );
      } else {
        add('ok', `  ${band} profiles`, `${profiles} discoverable`);
      }
    }
    print('Bands');

    // -- the reviewer's own account, if it exists yet ------------------------
    for (const mobile of mobiles) {
      const account = await prisma.user.findUnique({
        where: { mobile },
        select: {
          status: true,
          networthCategory: true,
          setupFeePaidAt: true,
          identityVerifiedAt: true,
          profile: { select: { status: true, visibility: true } },
        },
      });

      if (!account) {
        add(
          'info',
          maskMobile(mobile),
          'no account yet; the first reviewer sign-in creates and provisions one',
        );
        continue;
      }

      const provisioned = account.setupFeePaidAt !== null && account.identityVerifiedAt !== null;
      const detail =
        `${account.status}, ${account.networthCategory}, ` +
        `fee ${account.setupFeePaidAt ? 'paid' : 'unpaid'}, ` +
        `identity ${account.identityVerifiedAt ? 'verified' : 'unverified'}, ` +
        `profile ${account.profile ? `${account.profile.status}/${account.profile.visibility}` : 'missing'}`;

      if (provisioned && account.profile?.status === 'APPROVED') {
        add('ok', maskMobile(mobile), detail);
      } else if (provisioned) {
        add(
          'warn',
          maskMobile(mobile),
          `${detail}; the profile is not approved, so nothing is browsable`,
        );
      } else {
        add('warn', maskMobile(mobile), `${detail}; the next reviewer sign-in will provision it`);
      }
    }
    print('Reviewer accounts');
  } catch (error: unknown) {
    // A checklist that disappears when the connection fails tells an operator
    // nothing; say what was checked and why the rest could not be.
    add('fail', 'database', summarize(error));
    print('Data');
  } finally {
    await prisma.$disconnect();
  }

  if (failures > 0) {
    process.stdout.write(
      `\n${failures} check${failures === 1 ? '' : 's'} failed. Fix those before submission.\n`,
    );
  } else {
    process.stdout.write(
      '\nEvery check passed. A reviewer can reach a feed with something in it.\n',
    );
  }
  return failures > 0 ? 1 : 0;
}

loadRootEnv();

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    process.stdout.write(`\nReview readiness could not run: ${message}\n`);
    process.exitCode = 1;
  });
