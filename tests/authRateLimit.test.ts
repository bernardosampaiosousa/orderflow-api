import express from 'express';
import request from 'supertest';
import type { Pool } from 'mysql2/promise';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { errorHandler } from '../src/lib/errors.js';
import { authRateLimit } from '../src/middleware/authRateLimit.js';
import { login } from '../src/lib/schemas.js';

const SECRET = 'another-very-long-test-secret-with-no-real-value';

describe('authentication request limits', () => {
  it('blocks repeated login requests before querying MySQL and ignores spoofed forwarded IPs', async () => {
    const execute = vi.fn(async () => [[], []]);
    const db = { execute, query: vi.fn(async () => [[], []]) } as unknown as Pool;
    const app = createApp(db, SECRET);
    for (let i = 0; i < 8; i++) {
      const res = await request(app).post('/api/auth/login')
        .set('X-Forwarded-For', '192.0.2.' + (i + 1))
        .send({ email: 'customer@example.com', password: 'wrong-password' });
      expect(res.status).toBe(401);
    }
    const blocked = await request(app).post('/api/auth/login')
      .set('X-Forwarded-For', '192.0.2.100')
      .send({ email: 'customer@example.com', password: 'wrong-password' });
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe('RATE_LIMITED');
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
    expect(execute).toHaveBeenCalledTimes(8);

    // Registration has its own quota; public health is unaffected.
    for (let i = 0; i < 8; i++) {
      expect((await request(app).post('/api/auth/register').send({})).status).toBe(400);
    }
    expect((await request(app).post('/api/auth/register').send({})).status).toBe(429);
    expect((await request(app).get('/health')).status).toBe(200);
  });

  it('resets the quota when the next window starts', async () => {
    let time = 1_000;
    const app = express();
    app.post('/', authRateLimit(() => time), (_req, res) => { res.sendStatus(204); });
    app.use(errorHandler);
    for (let i = 0; i < 8; i++) {
      expect((await request(app).post('/')).status).toBe(204);
    }
    const blocked = await request(app).post('/');
    expect(blocked.status).toBe(429);
    expect(blocked.headers['retry-after']).toBe('59');
    time = 60_000;
    expect((await request(app).post('/')).status).toBe(204);
  });

  it('bounds client tracking without evicting existing quotas', async () => {
    let time = 0;
    const app = express();
    // Trust the test proxy only to exercise distinct client keys.
    app.set('trust proxy', 'loopback');
    app.post('/', authRateLimit(() => time, 1), (_req, res) => { res.sendStatus(204); });
    app.use(errorHandler);
    const send = (ip: string) => request(app).post('/').set('X-Forwarded-For', ip);
    expect((await send('192.0.2.1')).status).toBe(204);
    expect((await send('192.0.2.2')).status).toBe(429);
    expect((await send('192.0.2.1')).status).toBe(204);
    time = 60_000;
    expect((await send('192.0.2.2')).status).toBe(204);
  });

  it('rejects login passwords longer than registration permits', () => {
    expect(login.safeParse({ email: 'customer@example.com', password: 'x'.repeat(128) }).success).toBe(true);
    expect(login.safeParse({ email: 'customer@example.com', password: 'x'.repeat(129) }).success).toBe(false);
  });

  it('documents the login limit and both 429 responses in OpenAPI', async () => {
    const db = {} as Pool;
    const res = await request(createApp(db, SECRET)).get('/openapi.json');
    const paths = res.body.paths;
    expect(paths['/api/auth/login'].post.requestBody.content['application/json'].schema.properties.password.maxLength).toBe(128);
    for (const path of ['/api/auth/login', '/api/auth/register']) {
      expect(paths[path].post.responses['429'].headers['Retry-After']).toBeDefined();
    }
  });
});
