import { Msg91EmailGateway } from './email.gateway';

/**
 * The MSG91 email gateway.
 *
 * The tests that matter are the failure ones. MSG91 answers HTTP 200 to sends it
 * has rejected in the body, so a gateway that trusted the status would report a
 * delivered code that never left the vendor — and the member would sit on the
 * code screen waiting for a message that does not exist.
 */

const CONFIG = {
  authKey: 'key_test',
  fromEmail: 'no-reply@example.com',
  fromName: 'Networth Matrimony',
  templateId: 'otp_template',
  templateVariable: 'otp',
  replyTo: 'founder@example.com',
  sendUrl: 'https://email.test/send',
};

function respond(body: unknown, ok = true, status = 200) {
  return {
    ok,
    status,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  } as unknown as Response;
}

describe('Msg91EmailGateway', () => {
  const originalFetch = global.fetch;
  const fetchMock = jest.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    global.fetch = fetchMock as unknown as typeof fetch;
  });

  afterAll(() => {
    global.fetch = originalFetch;
  });

  it('is unconfigured when the template id is missing', () => {
    expect(new Msg91EmailGateway({ ...CONFIG, templateId: '' }).configured).toBe(false);
    expect(new Msg91EmailGateway(CONFIG).configured).toBe(true);
  });

  it('reports the template id apart from the rest, so readiness can name it', () => {
    // `configured` is false for any of the four values, so on its own it sends
    // an operator looking for the authkey when the template is what is missing.
    const noTemplate = new Msg91EmailGateway({ ...CONFIG, templateId: '  ' });
    expect(noTemplate.templateConfigured).toBe(false);
    expect(noTemplate.configured).toBe(false);

    const noKey = new Msg91EmailGateway({ ...CONFIG, authKey: '' });
    expect(noKey.templateConfigured).toBe(true);
    expect(noKey.configured).toBe(false);
  });

  it('refuses to send when unconfigured', async () => {
    const gateway = new Msg91EmailGateway({ ...CONFIG, authKey: '  ' });
    await expect(gateway.sendOtp({ email: 'a@b.com', code: '123456' })).rejects.toThrow(
      /not configured/,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sends the template, the sender, the reply address and the code as a variable', async () => {
    fetchMock.mockResolvedValue(respond({ message: 'req_123' }));
    const gateway = new Msg91EmailGateway(CONFIG);

    const result = await gateway.sendOtp({ email: 'a@b.com', code: '123456' });

    expect(result.providerMessageId).toBe('req_123');
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(CONFIG.sendUrl);
    expect(new Headers(init.headers).get('authkey')).toBe('key_test');
    expect(JSON.parse(String(init.body))).toEqual({
      template_id: 'otp_template',
      from: { email: 'no-reply@example.com', name: 'Networth Matrimony' },
      // A reply to a no-reply sender is otherwise a message nobody reads.
      reply_to: [{ email: 'founder@example.com' }],
      recipients: [{ to: [{ email: 'a@b.com' }], variables: { otp: '123456' } }],
    });
  });

  it('leaves out the reply address when none is configured', async () => {
    fetchMock.mockResolvedValue(respond({ message: 'req_123' }));
    const gateway = new Msg91EmailGateway({ ...CONFIG, replyTo: '' });

    await gateway.sendOtp({ email: 'a@b.com', code: '123456' });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).not.toHaveProperty('reply_to');
  });

  it('treats an HTTP 200 with hasError as a failure', async () => {
    fetchMock.mockResolvedValue(respond({ hasError: true, message: 'template not approved' }));
    const gateway = new Msg91EmailGateway(CONFIG);

    await expect(gateway.sendOtp({ email: 'a@b.com', code: '123456' })).rejects.toThrow(
      /template not approved/,
    );
  });

  it('treats an error body as a failure even when the status is fine', async () => {
    fetchMock.mockResolvedValue(respond({ type: 'error', message: 'unverified domain' }));
    const gateway = new Msg91EmailGateway(CONFIG);

    await expect(gateway.sendOtp({ email: 'a@b.com', code: '123456' })).rejects.toThrow(
      /unverified domain/,
    );
  });

  it('surfaces a non-2xx status', async () => {
    fetchMock.mockResolvedValue(respond({ message: 'unauthorised' }, false, 401));
    const gateway = new Msg91EmailGateway(CONFIG);

    await expect(gateway.sendOtp({ email: 'a@b.com', code: '123456' })).rejects.toThrow(/HTTP 401/);
  });
});
