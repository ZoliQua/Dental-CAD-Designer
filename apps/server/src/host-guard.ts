// apps/server/src/host-guard.ts
//
// Refuses every routed request whose `Host` is not a loopback name (ADR-020, amendment
// 2026-12-30). Without it, a website could point its own name at 127.0.0.1 (DNS
// rebinding). The browser would then treat this server as part of that website,
// CORS would not apply, and the page could read the token and every scan.
//
// The bind address is fixed to `localhost` (index.ts), so the list is fixed too.
// Whoever makes the bind address configurable must extend it here on purpose.
import type { FastifyInstance } from 'fastify';

const LOOPBACK_HOST = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::(\d{1,5}))?$/i;

/** True for `localhost`, `127.0.0.1` or `[::1]`, with any valid port or none.
 * Matches the whole header, so user info, a trailing dot or a list is refused. */
export function isLoopbackHostHeader(host: string | undefined): boolean {
  const match = LOOPBACK_HOST.exec(host ?? '');
  return match !== null && Number(match[1] ?? 0) <= 65535;
}

/** A URL that cannot be decoded gets Fastify's own 400 before any hook, and no
 * route sees it either. Must be registered before every other hook and route, so that nothing else
 * sees a refused request. The answer does not repeat the header. */
export function registerHostGuard(app: FastifyInstance): void {
  app.addHook('onRequest', async (request, reply) => {
    // Two `Host` headers: Node keeps the first and hides the second.
    const count = request.raw.rawHeaders.filter((h, i) => i % 2 === 0 && h.toLowerCase() === 'host').length;
    // `GET http://other.example/…` names a second host in the request line.
    const plainTarget = request.raw.url?.startsWith('/') === true;
    if (plainTarget && count <= 1 && isLoopbackHostHeader(request.headers.host)) return;
    return reply.code(403).send({
      error: 'host-not-allowed',
      message: 'this server answers only on localhost, 127.0.0.1 or [::1]',
    });
  });
}
