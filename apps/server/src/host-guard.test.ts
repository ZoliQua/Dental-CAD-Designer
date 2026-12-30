// The Host allowlist (ADR-020, amendment 2026-12-30): a website that points its
// own name at 127.0.0.1 (DNS rebinding) must not reach any route.
import { mkdtempSync, rmSync } from 'node:fs';
import { connect, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './app.js';
import { isLoopbackHostHeader } from './host-guard.js';
import { collectRouteRecords, routeKey, type RouteRecord } from './route-audit.js';

const TOKEN = 'synthetic-host-guard-token';

const ALLOWED = [
  'localhost', 'localhost:4100', 'localhost:5187', 'LOCALHOST:4100', 'LocalHost',
  '127.0.0.1', '127.0.0.1:4100', '[::1]', '[::1]:4100',
];

const REFUSED = [
  'evil.example', 'evil.example:4100', 'EVIL.EXAMPLE:4100',
  'localhost.evil.example', 'localhost.evil.example:4100', '127.0.0.1.evil.example',
  'evil.localhost', 'evillocalhost', 'localhost-evil.example',
  'localhost@evil.example', 'evil.example@localhost:4100', 'localhost:4100@evil.example',
  'user:pass@localhost:4100',
  'localhost.', 'localhost.:4100', '127.0.0.1.',
  '', ' ', ':4100', 'localhost:', 'localhost:abc', 'localhost:4100:80', 'localhost:123456', 'localhost:65536',
  'http://localhost:4100', 'localhost/', 'localhost#', 'localhost?x', 'localhost\\evil', 'localhost evil.example',
  'localhost,evil.example', 'localhost:4100, evil.example',
  '0.0.0.0', '0.0.0.0:4100', '127.0.0.2', '127.1', '2130706433', '0x7f.0.0.1', '192.168.1.5:4100',
  '::1', '::1:4100', '[::1', '[::]', '[::2]:4100', '[::ffff:127.0.0.1]:4100', '[::1].evil.example', '[::1]evil',
];

describe('isLoopbackHostHeader', () => {
  it.each(ALLOWED)('allows %j', (host) => expect(isLoopbackHostHeader(host)).toBe(true));
  it.each(REFUSED)('refuses %j', (host) => expect(isLoopbackHostHeader(host)).toBe(false));
  it('refuses a missing header', () => expect(isLoopbackHostHeader(undefined)).toBe(false));
});

describe('the Host guard on the built server', () => {
  let app: FastifyInstance;
  let handlerRuns = 0;
  const records: RouteRecord[] = [];
  const collect = collectRouteRecords(records);
  const meshDataDir = mkdtempSync(join(tmpdir(), 'dqcad-host-mesh-'));
  const toothLibraryDataDir = mkdtempSync(join(tmpdir(), 'dqcad-host-tooth-'));

  beforeAll(async () => {
    app = await buildApp({
      meshDataDir,
      toothLibraryDataDir,
      authToken: TOKEN,
      onRoute(routeOptions) {
        collect.call(this, routeOptions);
        const handler = routeOptions.handler;
        routeOptions.handler = function (request, reply) {
          handlerRuns += 1;
          return handler.call(this, request, reply);
        };
      },
    });
    await app.listen({ port: 0, host: '127.0.0.1' });
  });
  beforeEach(() => {
    handlerRuns = 0;
  });
  afterAll(async () => {
    await app.close();
    rmSync(meshDataDir, { recursive: true, force: true });
    rmSync(toothLibraryDataDir, { recursive: true, force: true });
  });

  it('refuses a foreign Host on EVERY route before a handler runs, even with a valid token', async () => {
    const keys = records.map((r) => routeKey(r.method, r.url));
    for (const key of ['GET /api/health', 'GET /api/auth/bootstrap', 'GET /api/cases/:id', 'POST /api/cases']) {
      expect(keys).toContain(key);
    }
    for (const r of records) {
      const response = await app.inject({
        method: r.method as 'GET',
        url: r.url.replace(/:[^/]+/g, 'placeholder').replace('*', '/api/health'),
        headers: { host: 'evil.example:4100', authorization: `Bearer ${TOKEN}` },
      });
      expect(response.statusCode, routeKey(r.method, r.url)).toBe(403);
      if (r.method !== 'HEAD') expect(response.json().error).toBe('host-not-allowed');
      expect(response.body).not.toContain(TOKEN);
      expect(response.body).not.toContain('evil.example');
    }
    expect(handlerRuns).toBe(0);
  });

  it('refuses a foreign Host on an unknown path and on a CORS preflight', async () => {
    const headers = { host: 'evil.example:4100' };
    expect((await app.inject({ method: 'GET', url: '/nothing', headers })).statusCode).toBe(403);
    const preflight = await app.inject({
      method: 'OPTIONS',
      url: '/api/cases',
      headers: { ...headers, origin: 'http://localhost:5173', 'access-control-request-method': 'POST' },
    });
    expect(preflight.statusCode).toBe(403);
  });

  // `inject` replaces an empty Host by its own; that case runs on a socket below.
  it.each(REFUSED.filter((host) => host !== ''))('does not give the token to Host %j', async (host) => {
    const response = await app.inject({ method: 'GET', url: '/api/auth/bootstrap', headers: { host } });
    expect(response.statusCode).toBe(403);
    expect(response.body).not.toContain(TOKEN);
    expect(handlerRuns).toBe(0);
  });

  it.each(ALLOWED)('serves Host %j', async (host) => {
    const response = await app.inject({ method: 'GET', url: '/api/auth/bootstrap', headers: { host } });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ token: TOKEN });
  });

  /** One raw request on a real socket: `inject` always adds a Host. */
  function raw(request: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const socket = connect((app.server.address() as AddressInfo).port, '127.0.0.1', () => socket.write(request));
      let answer = '';
      socket.on('data', (chunk) => (answer += chunk.toString()));
      socket.on('end', () => resolve(answer));
      socket.on('error', reject);
    });
  }

  it.each([
    ['HTTP/1.0 without a Host', 'GET /api/auth/bootstrap HTTP/1.0\r\n\r\n', /^HTTP\/1\.1 403/],
    ['HTTP/1.1 without a Host', 'GET /api/auth/bootstrap HTTP/1.1\r\nConnection: close\r\n\r\n', /^HTTP\/1\.1 400/],
    ['an empty Host', 'GET /api/auth/bootstrap HTTP/1.1\r\nHost:\r\nConnection: close\r\n\r\n', /^HTTP\/1\.1 403/],
    ['a full URL as the target', 'GET http://evil.example/api/auth/bootstrap HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n', /^HTTP\/1\.1 403/],
    ['a URL that cannot be decoded', 'GET /api/%zz HTTP/1.1\r\nHost: evil.example\r\nConnection: close\r\n\r\n', /^HTTP\/1\.1 400/],
    ['a foreign Host, then a good one', 'GET /api/auth/bootstrap HTTP/1.1\r\nHost: evil.example\r\nHost: localhost\r\nConnection: close\r\n\r\n', /^HTTP\/1\.1 40[03]/],
    ['a good Host, then a foreign one', 'GET /api/auth/bootstrap HTTP/1.1\r\nHost: localhost\r\nHost: evil.example\r\nConnection: close\r\n\r\n', /^HTTP\/1\.1 40[03]/],
  ])('refuses %s on a real socket', async (_name, request, status) => {
    const answer = await raw(request);
    expect(answer).toMatch(status);
    expect(answer).not.toContain(TOKEN);
    expect(handlerRuns).toBe(0);
  });

  it('a foreign Origin can neither read the token nor change anything', async () => {
    const origin = 'http://evil.example';
    const read = await app.inject({ method: 'GET', url: '/api/auth/bootstrap', headers: { origin } });
    expect(read.headers['access-control-allow-origin']).toBe('http://localhost:5173');
    const write = await app.inject({ method: 'POST', url: '/api/cases', headers: { origin }, payload: { name: 'x' } });
    expect(write.statusCode).toBe(401);
    expect(handlerRuns).toBe(1); // the read only
  });
});
