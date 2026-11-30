import { Injectable, Logger } from '@nestjs/common';
import { PrismaClient } from '../prisma/prisma-client';
import { ClockService } from '../common/clock/clock.service';

/**
 * One UTC day of SMS-budget activity.
 *
 * Read by the operator who has to decide whether `OTP_MAX_REQUESTS_PER_NUMBER`
 * is the right number. The caps are counted in rows, so the rows are what this
 * reports: `attempts` is every code minted, which is every slot spent, and
 * `sends` is the subset a provider accepted, which is every message paid for.
 */
export interface OtpBudgetDay {
  /** The UTC day these numbers describe, `YYYY-MM-DD`. */
  day: string;
  /** Codes minted today. Every row spends one slot of an allowance. */
  attempts: number;
  /** Today's codes that a provider accepted, and so cost an SMS or an email. */
  sends: number;
  /**
   * Today's codes that no provider accepted: a development echo, a send the
   * vendor rejected, or an administrator code written to the log because SMS is
   * unconfigured. This is the gap between what the caps allow and what is billed.
   */
  undelivered: number;
}

/** Midnight UTC on the day `now` falls in. */
function startOfUtcDay(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

/**
 * Counts today's OTP attempts and sends from the table the budget already trusts.
 *
 * The alternative — a counter incremented in this process — was rejected for the
 * reason the push backlog rejected it: it resets on deploy, so a restart at noon
 * would report half a day and the caps would be tuned against the wrong number.
 * `OtpRequest` is written on every attempt and now records when a provider
 * accepted it, so both counts survive a restart and describe the same rows the
 * refusals were measured against.
 *
 * Depends on nothing but the client and the clock, like `PushBacklogService`, so
 * the health module can report it without importing the auth graph. A refusal is
 * deliberately not counted here: it is not a row, and the structured
 * `[otp-budget]` line the service logs is where a wave of 429s is counted.
 */
@Injectable()
export class OtpBudgetStatusService {
  private readonly logger = new Logger(OtpBudgetStatusService.name);

  constructor(
    private readonly prisma: PrismaClient,
    private readonly clock: ClockService,
  ) {}

  /**
   * Today's counts, or null when they could not be read.
   *
   * Null rather than zeros, for the same reason an unreadable push queue is
   * null: "could not ask" and "nothing happened" are different facts, and zeros
   * for a failed query would read as a quiet day.
   *
   * Both counts are scoped to rows created today, so they partition: `sends`
   * cannot exceed `attempts` across a midnight boundary, and `undelivered` is
   * exactly the attempts that never reached a provider. A code minted at 23:59
   * and delivered at 00:00 belongs to yesterday's attempt and yesterday's send.
   */
  async measure(): Promise<OtpBudgetDay | null> {
    const dayStart = startOfUtcDay(this.clock.now());
    try {
      const [attempts, sends] = await Promise.all([
        this.prisma.otpRequest.count({ where: { createdAt: { gte: dayStart } } }),
        this.prisma.otpRequest.count({
          where: { createdAt: { gte: dayStart }, sentAt: { gte: dayStart } },
        }),
      ]);

      return {
        day: dayStart.toISOString().slice(0, 10),
        attempts,
        sends,
        undelivered: Math.max(0, attempts - sends),
      };
    } catch (error) {
      const code = (error as Error & { code?: string })?.code ?? '';
      this.logger.error(
        `Could not count today's OTP activity for readiness.${code ? ` [${code}]` : ''}`,
        error instanceof Error ? error.stack : String(error),
      );
      return null;
    }
  }
}
