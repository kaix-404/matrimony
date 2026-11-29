import { ApiError, describeOtpSendFailure, describeWait, parseApiErrorBody } from './api-errors';

/**
 * How an OTP that was not sent reaches the user.
 *
 * The screen used to print whatever the client threw, so an undeliverable code
 * arrived as `API 503: {"statusCode":503,...}` — a wall of JSON that suggests
 * the user did something wrong when in fact nothing they can change will help.
 * These tests pin the three halves of the fix: the error body is parsed into a
 * typed error, the one cause we can name gets copy written for a phone, and a
 * refusal that says how long to wait reports that delay instead of "later".
 */

function apiError(
  status: number,
  code: string | null,
  message = 'nope',
  retryAfterSeconds: number | null = null,
): ApiError {
  return new ApiError(status, message, code, retryAfterSeconds);
}

describe('parseApiErrorBody', () => {
  it('reads the message and code out of a Nest error body', () => {
    expect(
      parseApiErrorBody(
        JSON.stringify({ statusCode: 503, code: 'SMS_UNAVAILABLE', message: 'unavailable' }),
      ),
    ).toEqual({ message: 'unavailable', code: 'SMS_UNAVAILABLE', retryAfterSeconds: null });
  });

  it('joins the validation messages Nest returns as a list', () => {
    expect(
      parseApiErrorBody(JSON.stringify({ statusCode: 400, message: ['mobile bad', 'purpose bad'] }))
        .message,
    ).toBe('mobile bad; purpose bad');
  });

  it('leaves the code null when the API sent none', () => {
    expect(parseApiErrorBody(JSON.stringify({ statusCode: 400, message: 'bad' })).code).toBeNull();
  });

  it('reads the retry hint the cooldown and the SMS budget both send', () => {
    expect(
      parseApiErrorBody(
        JSON.stringify({ statusCode: 429, message: 'Too many codes', retry_after_seconds: 3417 }),
      ).retryAfterSeconds,
    ).toBe(3417);
  });

  it('ignores a retry hint that is not positive whole seconds', () => {
    // A zero, a negative or a string would become a wait the user cannot act on,
    // so each is dropped rather than shown.
    for (const value of [0, -30, '60', null, undefined]) {
      const parsed = parseApiErrorBody(
        JSON.stringify({ statusCode: 429, message: 'Too many codes', retry_after_seconds: value }),
      );
      expect(parsed.retryAfterSeconds).toBeNull();
    }
  });

  it('keeps a non-JSON body, such as a proxy error page, as a short excerpt', () => {
    const { message, code, retryAfterSeconds } = parseApiErrorBody(
      '  <html>502 Bad Gateway</html>  ',
    );

    expect(message).toBe('<html>502 Bad Gateway</html>');
    expect(code).toBeNull();
    expect(retryAfterSeconds).toBeNull();
  });

  it('returns nothing for a body that is not even text', () => {
    expect(parseApiErrorBody('')).toEqual({
      message: null,
      code: null,
      retryAfterSeconds: null,
    });
  });
});

describe('describeWait', () => {
  it('speaks in seconds under two minutes', () => {
    expect(describeWait(1)).toBe('1 second');
    expect(describeWait(45)).toBe('45 seconds');
    expect(describeWait(119)).toBe('119 seconds');
  });

  it('switches to minutes and then hours', () => {
    expect(describeWait(120)).toBe('2 minutes');
    expect(describeWait(3417)).toBe('57 minutes');
    expect(describeWait(7200)).toBe('2 hours');
  });

  it('rounds up, because early is another refusal', () => {
    // 56 minutes and change is 57: telling someone 56 sends them back into the
    // ceiling for the last few seconds of it.
    expect(describeWait(3416.2)).toBe('57 minutes');
  });
});

describe('describeOtpSendFailure', () => {
  it('explains an undeliverable code in words a user can act on', () => {
    const message = describeOtpSendFailure(apiError(503, 'SMS_UNAVAILABLE'));

    expect(message).toMatch(/could not text your code/i);
    expect(message).toMatch(/try again/i);
  });

  it('never repeats the operator diagnostic on the user screen', () => {
    // The API's own wording names the vendor; that belongs in logs.
    const message = describeOtpSendFailure(
      apiError(503, 'SMS_UNAVAILABLE', 'Recharge the MSG91 wallet.'),
    );

    expect(message).not.toMatch(/MSG91|credit|wallet|recharge/i);
  });

  it('names the wait the SMS budget asked for', () => {
    // The budget reports when its oldest request leaves the window; without it a
    // fifty-seven minute wait read as "try later", the same as sixty seconds.
    const message = describeOtpSendFailure(
      apiError(
        429,
        null,
        'Too many verification codes requested for this number; please try again later.',
        3417,
      ),
    );

    expect(message).toBe(
      'Too many verification codes requested for this number; please try again later. ' +
        'Try again in 57 minutes.',
    );
  });

  it('names the shorter wait of the cooldown the same way', () => {
    const message = describeOtpSendFailure(
      apiError(429, null, 'Please wait before requesting another code', 60),
    );

    expect(message).toBe('Please wait before requesting another code. Try again in 60 seconds.');
  });

  it('names the wait the email code route now asks for', () => {
    // `/auth/email/otp` spends the same per-number and per-source budget, so its
    // 429 carries the same hint — including the per-source sentence, which no
    // SMS screen ever sees.
    const message = describeOtpSendFailure(
      apiError(
        429,
        null,
        'Too many verification codes requested from this network; please try again later.',
        1800,
      ),
    );

    expect(message).toBe(
      'Too many verification codes requested from this network; please try again later. ' +
        'Try again in 30 minutes.',
    );
  });

  it('leaves a coded email refusal to its own message', () => {
    // The screen now pipes every email failure through this function, which was
    // written for SMS: an `EMAIL_UNAVAILABLE` 503 must not be rewritten as a text
    // message that was never sent.
    const message = describeOtpSendFailure(
      apiError(503, 'EMAIL_UNAVAILABLE', 'Email verification is temporarily unavailable.'),
    );

    expect(message).toBe('Email verification is temporarily unavailable.');
  });

  it('falls back to the API message for a refusal that named no wait', () => {
    expect(describeOtpSendFailure(apiError(429, 'RATE_LIMITED', 'Too many requests'))).toBe(
      'Too many requests',
    );
  });

  it('does not mistake a same-message error from another status for the SMS refusal', () => {
    expect(describeOtpSendFailure(apiError(500, null, 'Internal server error'))).toBe(
      'Internal server error',
    );
  });

  it('uses the thrown message when a plain Error escapes the client', () => {
    expect(describeOtpSendFailure(new Error('Network request failed'))).toBe(
      'Network request failed',
    );
  });

  it('has a last resort for something that is not an Error at all', () => {
    expect(describeOtpSendFailure({ weird: true })).toBe('Could not send the code.');
  });
});
