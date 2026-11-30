import { Logger } from '@nestjs/common';
import { FrozenClock } from '../common/clock/clock.service';
import { createFakeOtpTable, type FakeOtpTable } from '../testing/fake-otp-table';
import { OtpBudgetStatusService } from './otp-budget-status.service';

/**
 * The daily numbers the caps are tuned against.
 *
 * They are counted from `OtpRequest` rather than from a counter in the process,
 * so a deploy at noon does not restart the day and a refused wave is measured
 * against the rows it was refused over. These tests pin the two halves — every
 * code minted is an attempt, only a provider acceptance is a send — and the UTC
 * boundary, because a day that shifts with the server's local timezone would
 * make yesterday's numbers depend on where the API woke up.
 */
function makeService(table: FakeOtpTable, clock: FrozenClock): OtpBudgetStatusService {
  return new OtpBudgetStatusService({ otpRequest: table } as never, clock);
}

const MOBILE = '9876543210';

describe('OtpBudgetStatusService', () => {
  it('counts every minted code as an attempt and only delivered ones as sends', async () => {
    const clock = new FrozenClock(new Date('2026-03-01T09:00:00Z'));
    const table = createFakeOtpTable({ now: () => clock.now() });
    const service = makeService(table, clock);

    const delivered = await table.create({ data: { mobile: MOBILE, purpose: 'LOGIN' } });
    const echoed = await table.create({ data: { mobile: MOBILE, purpose: 'LOGIN' } });
    await table.update({ where: { id: delivered.id }, data: { sentAt: clock.now() } });

    await expect(service.measure()).resolves.toEqual({
      day: '2026-03-01',
      attempts: 2,
      // The echo nobody was sent still spent the number's allowance, which is why
      // attempts alone would size the caps against traffic that cost nothing.
      sends: 1,
      undelivered: 1,
    });

    expect(echoed.sentAt).toBeNull();
  });

  it('counts only the codes minted since UTC midnight', async () => {
    const clock = new FrozenClock(new Date('2026-02-28T23:40:00Z'));
    const table = createFakeOtpTable({ now: () => clock.now() });
    const service = makeService(table, clock);

    // Yesterday's row, delivered yesterday: it belongs to yesterday's numbers even
    // though the process is still the same one.
    const yesterday = await table.create({ data: { mobile: MOBILE, purpose: 'LOGIN' } });
    await table.update({ where: { id: yesterday.id }, data: { sentAt: clock.now() } });

    clock.set('2026-03-01T00:10:00Z');
    const today = await table.create({ data: { mobile: MOBILE, purpose: 'LOGIN' } });
    await table.update({ where: { id: today.id }, data: { sentAt: clock.now() } });

    await expect(service.measure()).resolves.toEqual({
      day: '2026-03-01',
      attempts: 1,
      sends: 1,
      undelivered: 0,
    });
  });

  it('dates the day in UTC, not in the host timezone', async () => {
    // 00:30 UTC is still the previous day in the Americas and already the next one
    // in India; a local-time boundary would move the numbers depending on where
    // the instance happens to run.
    const clock = new FrozenClock(new Date('2026-03-01T00:30:00Z'));
    const table = createFakeOtpTable({ now: () => clock.now() });
    const service = makeService(table, clock);

    await table.create({ data: { mobile: MOBILE, purpose: 'LOGIN' } });

    expect((await service.measure())?.day).toBe('2026-03-01');
  });

  it('reports null rather than zeros when the table cannot be read', async () => {
    const clock = new FrozenClock(new Date('2026-03-01T09:00:00Z'));
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const service = new OtpBudgetStatusService(
      {
        otpRequest: { count: jest.fn().mockRejectedValue(new Error('connection reset')) },
      } as never,
      clock,
    );

    // Zeros would read as a quiet day, which is the failure this report exists to
    // distinguish from a working one.
    await expect(service.measure()).resolves.toBeNull();
    expect(String(error.mock.calls[0]?.[0])).toMatch(/Could not count today's OTP activity/);

    error.mockRestore();
  });
});
