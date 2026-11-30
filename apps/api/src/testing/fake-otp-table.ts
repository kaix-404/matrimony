/**
 * An in-memory `otpRequest` table for tests that need the real `OtpService`.
 *
 * The service keeps its guarantees in the database: an attempt is counted with a
 * conditional increment, a code is claimed with a `status = PENDING` predicate,
 * expiry is a bound rather than a read-then-write, and the SMS budget is a count
 * of rows inside a time window. A double that ignored the predicates would let
 * the service look correct while the guarantee was gone, so this one applies
 * them — equality on plain values, `lt`/`gt` bounds, and `increment` patches.
 *
 * `createdAt` is a real `Date` taken from the injected clock, because the budget
 * queries compare it against a window boundary; insertion order is kept
 * separately as the tie-break, so two rows written in the same millisecond still
 * sort newest-first. `in` is supported alongside the comparison bounds, because
 * the budget asks for a class of purposes at once, and `gte` because the daily
 * counts start at midnight. `sentAt` defaults to null the way the column does, so
 * a row nobody marked still matches the conditional delivery update.
 */

/** One stored code. Known columns are typed so tests can read them back. */
export interface FakeOtpRow {
  id: string;
  codeHash: string;
  mobile: string;
  purpose: string;
  email: string | null;
  status: string;
  attempts: number;
  maxAttempts: number;
  resendAfterAt: Date;
  expiresAt: Date;
  verifiedAt: Date | null;
  consumedAt: Date | null;
  requestIpHash: string | null;
  requestDeviceId: string | null;
  sentAt: Date | null;
  createdAt: Date;
  /** Insertion order, so "newest first" survives rows sharing a timestamp. */
  sequence: number;
  [column: string]: unknown;
}

type Where = Record<string, unknown>;
type Patch = Record<string, unknown>;

export interface FakeOtpTable {
  rows: FakeOtpRow[];
  create(args: {
    data: Record<string, unknown>;
    select?: Record<string, boolean>;
  }): Promise<FakeOtpRow>;
  findFirst(args: {
    where: Where;
    orderBy?: { createdAt?: 'asc' | 'desc' };
    select?: Record<string, boolean>;
  }): Promise<FakeOtpRow | null>;
  count(args: { where: Where }): Promise<number>;
  update(args: { where: { id: string }; data: Patch }): Promise<FakeOtpRow>;
  updateMany(args: { where: Where; data: Patch }): Promise<{ count: number }>;
}

const time = (value: unknown): number => (value instanceof Date ? value.getTime() : Number(value));

function matches(row: FakeOtpRow, where: Where): boolean {
  return Object.entries(where).every(([column, expected]) => {
    if (expected !== null && typeof expected === 'object' && !(expected instanceof Date)) {
      const bound = expected as { lt?: unknown; gt?: unknown; gte?: unknown; in?: unknown[] };
      if ('lt' in bound) return time(row[column]) < time(bound.lt);
      if ('gt' in bound) return time(row[column]) > time(bound.gt);
      // The daily counts start at midnight, so the window is inclusive there.
      if ('gte' in bound) return time(row[column]) >= time(bound.gte);
      // The budget counts one class of purpose at a time, so `purpose: { in }`
      // has to behave like Prisma's rather than silently matching nothing.
      if ('in' in bound) return (bound.in ?? []).includes(row[column]);
      // Any other operator is not one the service uses; refusing it beats
      // pretending to understand it.
      return false;
    }
    return row[column] === expected;
  });
}

function apply(row: FakeOtpRow, data: Patch): void {
  for (const [column, value] of Object.entries(data)) {
    const change = value as { increment?: number } | null;
    row[column] =
      change !== null && typeof change === 'object' && 'increment' in change
        ? (row[column] as number) + (change.increment as number)
        : value;
  }
}

export function createFakeOtpTable(options: { now?: () => Date } = {}): FakeOtpTable {
  const rows: FakeOtpRow[] = [];
  let sequence = 0;
  const now = options.now ?? ((): Date => new Date());

  return {
    rows,
    create: async ({ data }) => {
      sequence += 1;
      const row = {
        id: `otp_${sequence}`,
        attempts: 0,
        verifiedAt: null,
        consumedAt: null,
        requestIpHash: null,
        requestDeviceId: null,
        sentAt: null,
        ...data,
        createdAt: now(),
        sequence,
      } as FakeOtpRow;
      rows.push(row);
      return row;
    },
    findFirst: async ({ where, orderBy }) => {
      const found = rows.filter((row) => matches(row, where));
      if (found.length === 0) return null;
      // Oldest first is what the budget asks for, to report when a slot frees up;
      // newest first is what every lookup wants, so a superseded code never
      // matches. Timestamps tie under a frozen clock, hence the sequence.
      const sign = orderBy?.createdAt === 'asc' ? 1 : -1;
      found.sort(
        (a, b) => sign * (a.createdAt.getTime() - b.createdAt.getTime() || a.sequence - b.sequence),
      );
      return found[0] ?? null;
    },
    count: async ({ where }) => rows.filter((row) => matches(row, where)).length,
    update: async ({ where, data }) => {
      const row = rows.find((candidate) => candidate.id === where.id);
      if (!row) throw new Error(`OTP request ${where.id} not found`);
      apply(row, data);
      return row;
    },
    updateMany: async ({ where, data }) => {
      let count = 0;
      for (const row of rows) {
        if (matches(row, where)) {
          apply(row, data);
          count += 1;
        }
      }
      return { count };
    },
  };
}
