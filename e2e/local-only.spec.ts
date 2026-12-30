import { request as httpRequest, type IncomingHttpHeaders } from 'node:http';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';

// ADR-020, amendment 2026-12-30: the dev server passes requests on to the API,
// so the attacks the API refuses must fail through it too. Plain Node requests:
// a browser does not let a test choose the Host header.

interface Answer {
  status: number;
  headers: IncomingHttpHeaders;
  body: string;
}

function ask(baseURL: string, path: string, headers: Record<string, string>, method = 'GET'): Promise<Answer> {
  const { hostname, port } = new URL(baseURL);
  return new Promise((resolve, reject) => {
    const req = httpRequest({ hostname, port, path, method, headers }, (res) => {
      let body = '';
      res.on('data', (chunk) => (body += String(chunk)));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

// The runner waits for the client only; the API starts a little later.
test.beforeEach(async ({ baseURL }) => {
  await expect.poll(async () => (await ask(baseURL!, '/api/health', {})).status, { timeout: 60_000 }).toBe(200);
});

test('a foreign Host gets nothing from the API through the dev server', async ({ baseURL }) => {
  for (const host of ['evil.example', 'evil.example:4100', 'localhost.evil.example', 'evil.localhost', '192.168.1.5']) {
    for (const path of ['/api/auth/bootstrap', '/api/health', '/api/cases']) {
      const answer = await ask(baseURL!, path, { host });
      expect(answer.status, `${host} ${path}`).toBe(403);
      expect(answer.body).not.toContain('"token"');
    }
  }
  // The same request with the real name works, so the 403 is about the name.
  expect((await ask(baseURL!, '/api/health', {})).status).toBe(200);
});

test('a page from another origin can neither read the dev server nor change a case', async ({ baseURL }) => {
  const file = `/@fs${fileURLToPath(new URL('../packages/kernel/package.json', import.meta.url))}?raw`;
  for (const origin of ['http://evil.example', 'http://localhost:3000']) {
    for (const path of ['/api/auth/bootstrap', '/api/cases', file]) {
      const answer = await ask(baseURL!, path, { origin });
      expect(answer.headers['access-control-allow-origin'], `${origin} ${path}`).not.toBe(origin);
      expect(answer.headers['access-control-allow-origin']).not.toBe('*');
    }
    const preflight = await ask(
      baseURL!,
      '/api/cases',
      { origin, 'access-control-request-method': 'POST', 'access-control-request-headers': 'authorization' },
      'OPTIONS',
    );
    expect(preflight.headers['access-control-allow-origin']).not.toBe(origin);
    expect((await ask(baseURL!, '/api/cases', { origin }, 'POST')).status).toBe(401);
  }
});

test('the dev server does not serve the token or the cases, not even to its own page', async ({ baseURL }) => {
  const root = fileURLToPath(new URL('..', import.meta.url));
  // The status is enough: never put the content of these files in a report.
  const statusOf = async (path: string) => (await ask(baseURL!, `/@fs${root}${path}`, {})).status;
  for (const query of ['', '?raw', '?url', '?import&raw', '?import&url', '?inline']) {
    for (const path of ['apps/server/data/auth-token', 'apps/server/prisma/dev.db', 'apps/server/.env', 'package.json']) {
      expect(await statusOf(`${path}${query}`), `${path}${query}`).toBe(403);
    }
  }
  expect(await statusOf('packages/kernel/package.json?raw')).toBe(200);
});

test('the licences are one click away', async ({ page }) => {
  await page.goto('/');
  const link = page.locator('.status-bar__licenses');
  await expect(link).toBeVisible();
  const text = await (await page.request.get((await link.getAttribute('href'))!)).text();
  expect(text).toContain('Apache License');
  expect(text).toContain('manifold-3d');
});
