import { describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import { Controller, Get, Ip, Module, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { configureApp } from './configure-app';
import type { Env } from './config/env';

/** Reports the address the app resolved, which is what the OTP budget keys on. */
@Controller('probe')
class IpProbeController {
  @Get()
  probe(@Ip() ip?: string): { ip: string | null } {
    return { ip: ip ?? null };
  }
}

@Module({ controllers: [IpProbeController] })
class IpProbeModule {}

const ENV = {
  NODE_ENV: 'production',
  API_GLOBAL_PREFIX: 'api',
  API_CORS_ORIGINS: [],
} as unknown as Env;

async function buildApp(): Promise<INestApplication> {
  const moduleRef = await Test.createTestingModule({ imports: [IpProbeModule] }).compile();
  const app = moduleRef.createNestApplication();
  configureApp(app, ENV);
  await app.init();
  return app;
}

/**
 * The address the per-source OTP budget counts.
 *
 * The service tests can only prove the ceiling works once it is handed a source;
 * they cannot prove the source is the caller's. On Render the socket peer is the
 * proxy, so without `trust proxy` every request would resolve to the same address
 * and the per-source budget would become one global budget — one stranger's
 * retries could exhaust the allowance for everyone else, and the rate limiter
 * keyed on the same value would throttle the whole service as a single client.
 */
describe('configureApp source address', () => {
  let app: INestApplication;

  beforeEach(async () => {
    app = await buildApp();
  });

  afterEach(async () => {
    if (app) await app.close();
  });

  it('reads the address the proxy recorded rather than the socket peer', async () => {
    const viaProxy = await request(app.getHttpServer())
      .get('/api/probe')
      .set('X-Forwarded-For', '203.0.113.7');

    expect(viaProxy.body.ip).toBe('203.0.113.7');
  });

  it('keeps a direct caller readable when no proxy header is present', async () => {
    const direct = await request(app.getHttpServer()).get('/api/probe');

    expect(direct.body.ip).toMatch(/^(::1|127\.0\.0\.1|::ffff:127\.0\.0\.1)$/);
  });

  it('ignores entries a caller added to the left of the proxy one', async () => {
    // The leftmost value is whatever the client chose to send. Trusting exactly
    // one hop means the key comes from the entry the proxy appended, so a caller
    // cannot pick its own budget bucket.
    const spoofed = await request(app.getHttpServer())
      .get('/api/probe')
      .set('X-Forwarded-For', '1.2.3.4, 203.0.113.7');

    expect(spoofed.body.ip).toBe('203.0.113.7');
  });
});
